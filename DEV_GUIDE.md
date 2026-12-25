# Dev Guide

Internal notes for contributors. This content is intentionally kept out of
README.md, which is published to package registries.

## Architecture

### Event flow

| CodeceptJS event     | Handler                         | Queued (`recorder`) | ReportPortal effect                                                                                                                                                                                                              |
| -------------------- | ------------------------------- | ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `workers.before`     | `onWorkersBegin`                | fallback only       | Sets `mainWorkersMode` so other handlers no-op on main. The launch was already started and shared in `bootstrapAll`; if a custom script skipped it, a recorder task starts the launch here (in time on v3 only).                 |
| `all.before`         | `onBegin`                       | no, awaited         | `connect()`: start or join the launch; wrap `output.log/debug/error`                                                                                                                                                             |
| `suite.before`       | `onSuiteBegin`                  | no, sync            | closes a suite that got no `suite.after` (two `Feature`s in one file) and finishes the ended suites; `startSuite`; `suite.tempId`; new `SuiteState`. Sync so `test.skipped` finds `suite.tempId`                                 |
| `test.before`        | `onTestBegin`                   | yes                 | closes a test that got no `test.after`; a retry (`_currentRetry > 0`) waits for `failedAttemptFinished`; `startTest` (named `test.title`, `retry: true` for a retry); `currentTest`                                              |
| `step.before`        | `onStepBegin`                   | yes                 | snapshot of the meta-step chain taken synchronously; `startMetaSteps` (open/close), then `startTestItem(STEP)`                                                                                                                   |
| `step.passed/failed` | `onStepPassed` / `onStepFailed` | no, sync state      | meta-step statuses; `failedStep` set or cleared                                                                                                                                                                                  |
| `step.after`         | `onStepEnd`                     | yes                 | `finishTestItem(step)`; clears `stepObj`, so `addLog` between steps goes to the test                                                                                                                                             |
| `test.passed`        | `onTestPassed`                  | no                  | `finishTestItem(PASSED)` on the running attempt (`runningAttempt`); skipped if already in `reportedTests`                                                                                                                        |
| `test.skipped`       | `onTestSkipped`                 | no                  | static skip (`Scenario.skip`, `xScenario`, `Scenario.todo`, `Feature.skip`): start + finish SKIPPED, `skipInfo.message` as description. Ignored when the test has started (runtime skip). `Feature.skip` starts its suite lazily |
| `test.failed`        | `onTestFailed`                  | no, async           | see below                                                                                                                                                                                                                        |
| `test.after`         | `onTestEnd`                     | yes                 | guard: only for the open test (an After hook failure also sends it for tests that never started); `closeCurrentTest`: finish `failedStep` and open meta-steps                                                                    |
| `suite.after`        | `onSuiteEnd`                    | yes                 | classify tests with no result (`reportUnfinishedTests`), wait for the test finishes in a worker (`waitForTestFinishes`), move the suite to `endedSuites`. `finishSuite` runs later, see below                                    |
| `hook.failed`        | `onHookFailed`                  | no, async           | only `AfterSuite`: CodeceptJS >= 4.2.9 sends no `test.failed` for it. Recorded with `addHookFailure`                                                                                                                             |
| `all.after`          | `onAllAfter`                    | no                  | `finishEndedSuites`: v4 pool workers emit no `all.result`                                                                                                                                                                        |
| `all.result`         | `onEnd`                         | yes                 | close the open suite, `finishEndedSuites`, finish `lazySuites` (safety net), then `finishLaunch` unless `launchId` is set. Queued because CodeceptJS 4 exits once the recorder is done                                           |
| `workers.result`     | `onWorkersEnd`                  | no                  | `finishLaunch`, status from `result.hasFailed`, unless `launchId`                                                                                                                                                                |

`test.failed` branches, in order:

1. **Hook failure** (`hookName` set, or no `tempId` for the helpers' own hooks): `addHookFailure` sets the launch FAILED and records the error in `SuiteState.hookFailures`. If a test of that suite is open and not reported, it is finished FAILED with the error. CodeceptJS fans out `test.failed` to every test with `hookName`, including passed ones; `reportedTests` ignores them.
2. **Runtime skip** (`test.pending`): `finishSkipped`: SKIPPED, no error log, launch untouched. Runtime skips never come through `test.skipped`.
3. **Normal failure**: error log (+ screenshot) on `failedStep`, else on the test; `finishTestItem(FAILED)`. `test.failed` carries the first attempt, so the item is the `runningAttempt`. The launch is FAILED only when `_currentRetry >= _retries` (the last attempt). `failedAttemptFinished` settles once ReportPortal has finished the item.

`suite.after` classification (`reportUnfinishedTests`): runtime-pending tests → SKIPPED; with a hook failure and no test started (BeforeSuite) the first test is FAILED with the hook error and the rest SKIPPED ("Skipped due to failure in hook"); with a hook failure, other started but unreported tests are finished SKIPPED; without one they get no result (debug log only). After/AfterSuite errors with no test to attach go to the suite as an error log and the suite is finished FAILED.

Suite finish: an `AfterSuite` failure may come after `suite.after`, so `onSuiteEnd` only puts the suite in `endedSuites`. `finishEndedSuites` finishes them with the next suite or at the end of the run: suite error log for unattached hook errors; no status unless one exists (ReportPortal derives it).

Two `Feature`s in one file: CodeceptJS sends no `test.after` and `suite.after` for any `Feature` but the last one (its docs allow one per file). The agent closes them itself (`closeCurrentTest`, `closeCurrentSuite`), otherwise the launch would wait for them forever.

Retries: every attempt is started with the test title, and attempts after the first with `retry: true`, so ReportPortal joins them into one test with a retry history, and only the last attempt counts in the statistics. The client chains a retry's start request on the start of the previous item with the same launch, parent and name, and sends its id as `retry_of`. It does not wait for that item to finish. ReportPortal detaches the previous attempt from the launch as soon as the retry starts, and items it creates under that attempt afterwards get no launch. So `onTestBegin` waits for `failedAttemptFinished`: the finish of the failed attempt, which the client sends only after its steps are finished and its error log is sent. This can't deadlock: the steps and `test.after` of the failed attempt are queued before the retry's `test.before`.

`finishLaunch` prints the report link and emits `reportportal.result`.

### Item tree

```text
Launch  "codeceptjs tests"                  startLaunch, or joined via launchId / RP_LAUNCH_ID
└─ Suite "Login"                            TEST, finished without status (FAILED if it holds an unattached hook error)
   ├─ Test "user logs in"                   STEP, hasStats: true; a retry: same name, retry: true
   │  ├─ Meta-step "I.login(user)"          STEP, hasStats: false; actor / page-object method
   │  │  ├─ Step "I.fillField(...)"         STEP; name = step.toString() (secrets masked), ≤ 300 chars
   │  │  └─ Step "I.click(...)"
   │  └─ Step "I.see(...)"                  failedStep: gets the error log + screenshot
   ├─ Test "not ready"                      STEP, SKIPPED; description = skipInfo.message, if any
   └─ Log (ERROR)                           suite error log: After/AfterSuite error with no test to attach
```

Meta-steps come from the `step.metaStep` chain. `onStepBegin` snapshots it synchronously (`snapshotMetaSteps`): CodeceptJS shares and mutates MetaStep objects between scheduling and execution. A snapshot entry holds `ref` (the MetaStep object), `key` (actor, name, args; used only for comparison, never reported) and `title` (masked `toString()`). `openMetaSteps` holds the levels the agent opened, outermost first. A level is reused only when both the same MetaStep object and the same key match; the rest are finished and new ones start under the deepest kept parent. No state is stored on CodeceptJS MetaStep objects.

Limitation: custom actor steps (`steps_file.js`) share one MetaStep per method, so identical consecutive calls stay merged in one meta-step.

### `run-workers`

```text
main process                                  worker 1..N (env inherited)
bootstrapAll (user's, then ours)
  connect() starts the launch
  shareLaunchId → RP_LAUNCH_ID  ───────────▶  plugin constructed → config.launchId = RP_LAUNCH_ID
onWorkersBegin → mainWorkersMode = true       onBegin → connect(): startLaunch({ id }) joins
                                              suites / tests / steps go into the shared launch
onWorkersEnd → finishLaunch, status via       onEnd → skipped (launchId is set)
  result.hasFailed; mainWorkersMode = false
```

**Why `bootstrapAll`.** Workers copy `process.env` when they are created, so `RP_LAUNCH_ID` must be
set before that. CodeceptJS 4 creates them right after `workers.before`, without waiting for the
recorder. `bootstrapAll` is the hook CodeceptJS (3 and 4) awaits after loading the tests and before
creating the workers, so the constructor wraps the config's `bootstrapAll`. Main's own
`config.launchId` stays unset, so main finishes the launch and workers never do.

The wrapper must stay a **native** `async` function: CodeceptJS up to 4.2.7
awaits only those. That is why `tsconfig.json` targets ES2017; a lower target compiles `async` away and
every worker gets its own launch.

**Why workers wait at the suite end.** CodeceptJS 4 terminates a worker 2 seconds after it reports
its result (`CODECEPT_AUTO_EXIT_TIMEOUT`), even with requests in flight; ReportPortal then marks the
open items as interrupted. So `onSuiteEnd` waits for the finishes of the suite's tests
(`waitForTestFinishes`) when `launchId` is set.

**Why `mainWorkersMode`.** CodeceptJS 4 re-emits every worker's `suite.*` / `test.*`
/ `step.*` event on the main process's `event.dispatcher`. Without a guard the main's
plugin would start a duplicate item tree for every worker event. `BaseReporter` checks the flag and
ignores every event except `workers.result`. v3 main never receives those events, so the flag is a
no-op there.

### Patterns in the code

- **Bind by method name.** Declaring `onX` is the subscription; `BaseReporter` looks it up in `EVENT_MAP` and ignores the events while `mainWorkersMode` is set.
- **`recorder.add` queue.** Handlers push work onto CodeceptJS's promise chain so client calls run in event order.
- **`tempId` stamping.** RP temp IDs are written onto CodeceptJS objects (`suite.tempId`, `test.tempId`, `step.tempId`); later handlers read parents from them. `RpSuite` / `RpTest` / `RpStep` add these fields.
- **`ClientResponse` = `{ tempId, promise }`.** Client calls return a temp ID at once and send in the background; `.promise` is awaited only where a result matters (`connect`, failure logs, `finishLaunch`).
- **Validate before `super()`.** The constructor throws on missing `apiKey` / `endpoint` / `project` before any listener is bound.
- **Output wrapping.** `onBegin` replaces `output.log/debug/error` with versions that also call `addLog` (TRACE / DEBUG / ERROR).
- **`addLog` arrow property.** Stays bound when users take it off `codeceptjs.container.plugins('reportportal')`; logs to the current step, else the test (`stepObj` is cleared on step end).
- **Screenshot helper at import.** `helper` is picked once at module load: the last loaded helper from `screenshotHelpers`. It is the only module-level state.
- **State fields.** `rpClient`, `launchObj`, `suiteObj` / `testObj` / `stepObj`, `failedStep`, `launchStatus`, `currentTest` (attempt `testObj` was started for), `failedAttemptFinished` (finish of the last failed attempt; a retry starts after it), `reportedTests` (`WeakSet`; every finish goes through it, so no item is finished twice), `suiteStates` (`WeakMap` of `SuiteState`: hook failures, `anyStarted`, `lazy`, `finished`), `currentSuite` (suite with no `suite.after` yet), `endedSuites` (ended, not finished yet), `testFinishes` (finish requests a worker waits for), `lazySuites` (`Feature.skip` suites not finished yet), `openMetaSteps` (meta-step levels the agent opened, outermost first), `itemMetadata` (pending attributes and description keyed by `tempId`, read in `finishTestItem` calls), `mainWorkersMode` (set on `workers.before`, cleared on `workers.result`; lives in `BaseReporter`).

### Prior art

- `ReportingApi`, `codeRef`, `testCaseId` → `agent-js-playwright/src/reportingApi.ts`, `src/utils.ts`.

## E2E tests

`e2e/` is a self-contained npm package (own `package.json` and `node_modules`; root deps and scripts are untouched). It runs a real CodeceptJS project with the built plugin against a **real, shared ReportPortal** and checks what actually landed there: launch fields, the full item tree, logs, metadata, and that `secret()` values are absent. It is not part of `npm test`. Needs Node >= 20.12 (`util.parseEnv`, global `fetch`); the published agent still supports Node >= 16.

### Layout

| Path                                       | Purpose                                                                                                                                                                                                                                                                                                                      |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `e2e/scripts/install-agent.js`             | `pretest`: `npm run build` + `npm pack` in the root, then `npm install --no-save` of the tarball (tests the published `files` / `exports`)                                                                                                                                                                                   |
| `e2e/codecept.conf.js`, `tests/`, `pages/` | Example project (FileSystem helper, no browser): pass/fail, page objects (meta-steps), `ReportingApi`, `addLog` + attachment, secrets, retries (`retries_test.js`), skipped tests (`skipped`, `skippedFeature`), hook failures (`beforeSuiteHook`, `beforeHook`, `afterSuiteHook`); `steps_file.js` holds custom actor steps |
| `e2e/plugins/rpResult.js`                  | Writes the `reportportal.result` payload to `e2e/output/rp-result-<E2E_RUN_ID>.json`, so specs know the launch UUID                                                                                                                                                                                                          |
| `e2e/specs/*.e2e.test.js`                  | Jest specs: `single`, `workers` (`run-workers 2 --suites`: one finished launch, same tree), `launchId` (`RP_LAUNCH_ID` launch stays IN_PROGRESS; the spec finishes it), `skippedIsNotIssue` (`--override` sets the option; `tests/skipped_test.js` only)                                                                     |
| `e2e/specs/expected.js`, `assertions.js`   | Expected trees, statistics and log texts; checks shared by the specs that run `tests/`                                                                                                                                                                                                                                       |
| `e2e/support/env.js`                       | Loads `e2e/.env` (real env vars win); fails fast without `RP_ENDPOINT` / `RP_API_KEY` / `RP_PROJECT`                                                                                                                                                                                                                         |
| `e2e/support/runCodecept.js`               | Spawns CodeceptJS with a fresh `E2E_RUN_ID`                                                                                                                                                                                                                                                                                  |
| `e2e/support/rpApi.js`                     | ReportPortal v1 reads; polls until the launch is finished and the item count is stable                                                                                                                                                                                                                                       |
| `e2e/support/tree.js`                      | Rebuilds the item tree from `parent` ids and compares it ignoring sibling order                                                                                                                                                                                                                                              |

### Run locally

```bash
cp e2e/.env.example e2e/.env             # fill in RP_ENDPOINT, RP_PROJECT, RP_API_KEY
cd e2e && npm install && npm test
npx jest specs/single.e2e.test.js        # one spec (after one npm test / node scripts/install-agent.js)
E2E_CODECEPTJS=3.7.5 npm test            # another CodeceptJS version (3.7.5 is the supported floor)
```

The agent is installed from a tarball, so rerun `node scripts/install-agent.js` after changing `src/`. `E2E_CODECEPTJS` installs `codeceptjs@<value>` in the same install command.

### Launches

Launches are **kept**, not cleaned up. Each is named `agent-js-codecept e2e` and tagged `e2e:agent-js-codecept`, `runId:<uuid>`, `mode:single|workers|launchId|skippedIsNotIssue`, `codeceptjs:<version>`. To find a run's launch, filter the launches by the `runId` attribute; every spec logs its run ID and launch link.

### Known agent bugs

Documented behavior the agent does not deliver yet is asserted with `it.failing`, so the suite stays green and Jest flags the test once the agent is fixed. Turn it into a plain `it` in the fix. There are none at the moment.

### CI

`.github/workflows/e2e.yml` runs on `workflow_dispatch` and PRs to `develop` / `master`, for CodeceptJS `3.7.5` (the supported floor), `3.7` (the latest 3.7.x) and `4.2` (`E2E_CODECEPTJS`). It needs the repo secrets `RP_ENDPOINT`, `RP_API_KEY`, `RP_PROJECT`. A `check` job skips the run when `RP_API_KEY` is empty (fork PRs). On failure `e2e/output` is uploaded as an artifact.

### Gotchas

- Reporting through the v2 endpoint is async, so reads go through v1 (an `/api/v2` endpoint is rewritten) and poll until the launch is finished and the item count is stable.
- RP assigns ids in arrival order and steps share millisecond start times, so the tree comparison ignores sibling order.
- Out of scope: screenshots on failure (need a browser helper).
- `Feature.skip` is reported only with CodeceptJS's CLI reporter; other reporters get no events for it.
- CodeceptJS `exports` hides `bin/`, so `runCodecept` resolves the CLI by path.
- CodeceptJS keeps only the outermost page object as a meta-step when one page object calls another.
- CodeceptJS before 3.7.4 sends no `test.failed` for `After` / `AfterSuite` failures (3.7.0 and 3.7.1 even pass the Suite to `test.after`), so the agent can't report them; 3.7.5 is the floor (also the first CodeceptJS release that accepts `--by suite`).
- The v1 item list holds only the last attempt of a retried test; the earlier attempts are in its `retries` field (no `launchId`), while their children are in the list. `support/tree.js` attaches them as `retries` nodes, and `support/rpApi.js` reads their own logs by item (`filter.eq.item`), since they are not in the launch's log list.
- Jest gives each spec file its own `process.env`, so `support/env.js` assigns the `e2e/.env` values one by one instead of calling `process.loadEnvFile()`.

## Release

Two workflows, the same as in the other JavaScript agents:

- `release.yml` runs on a push to `master` (or by hand). It takes the version from `VERSION` and `version_fragment`, creates the `v<version>` tag, sets the version in `package.json`, adds the `## [<version>] - <date>` heading to `CHANGELOG.md`, creates the GitHub release, merges `master` back into `develop` and sets the next `-SNAPSHOT` version there.
- `publish.yml` is triggered by `release.yml` (`version-released`). It builds, lints, tests and publishes the package to npm with OIDC (trusted publishing), so there is no npm token.

| `version_fragment` | Released version for `VERSION` = `5.0.0-SNAPSHOT` |
| ------------------ | ------------------------------------------------- |
| `patch`            | `5.0.0` (as is)                                   |
| `minor`            | `5.1.0`                                           |
| `major`            | `6.0.0`                                           |

To release: put the entries at the top of `CHANGELOG.md` without a version heading, check `VERSION` and `version_fragment`, and merge `develop` into `master`. Don't change the version in `package.json`: `npm version` fails when it is already set.

Keep Node.js 12 in the `create-tag` job: `npm version from-git` fails with the npm of newer Node.js when the tag already exists.

Changes only in `.github/**`, `README.md` or `CHANGELOG.md` don't start a release.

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
