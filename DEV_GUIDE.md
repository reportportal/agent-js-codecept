# Dev Guide

Internal notes for contributors. This content is intentionally kept out of
README.md, which is published to package registries.

## Architecture

### Event flow

| CodeceptJS event     | Handler                         | Queued (`recorder`) | ReportPortal effect                                                                                                                                                                                                                                                                                                                                      |
| -------------------- | ------------------------------- | ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `workers.before`     | `onWorkersBegin`                | no, sync            | main POSTs `/launch` via a Node subprocess (`src/sync-launch.ts`); result UUID stored in `mainLaunchId` and published as `RP_LAUNCH_ID` before workers are spawned. Sets `mainWorkersMode` so non-worker handlers no-op on main. A recorder task then runs `connect()` which joins the launch via `options.id` so `launchObj` exists for `onWorkersEnd`. |
| `all.before`         | `onBegin`                       | no, awaited         | `connect()`: start or join the launch; wrap `output.log/debug/error`                                                                                                                                                                                                                                                                                     |
| `suite.before`       | `onSuiteBegin`                  | no, sync            | `startTestItem(TEST)`; `suite.tempId`; new `SuiteState`. Sync so `test.skipped` finds `suite.tempId`                                                                                                                                                                                                                                                     |
| `test.before`        | `onTestBegin`                   | yes                 | reset step state; `startTestItem(STEP, hasStats)` named `test.title`; a retry (`_currentRetry > 0`) waits for `failedAttemptFinished`, then starts with `retry: true`; `currentTest`                                                                                                                                                                     |
| `step.before`        | `onStepBegin`                   | yes                 | snapshot of the meta-step chain taken synchronously; `startMetaSteps` (open/close), then `startTestItem(STEP)`                                                                                                                                                                                                                                           |
| `step.passed/failed` | `onStepPassed` / `onStepFailed` | no, sync state      | meta-step statuses; `failedStep` set or cleared                                                                                                                                                                                                                                                                                                          |
| `step.after`         | `onStepEnd`                     | yes                 | `finishTestItem(step)`; clears `stepObj`, so `addLog` between steps goes to the test                                                                                                                                                                                                                                                                     |
| `test.passed`        | `onTestPassed`                  | no                  | `finishTestItem(PASSED)` on the running attempt (`runningAttempt`); skipped if already in `reportedTests`                                                                                                                                                                                                                                                |
| `test.skipped`       | `onTestSkipped`                 | no                  | static skip (`Scenario.skip`, `xScenario`, `Scenario.todo`, `Feature.skip`): start + finish SKIPPED, `skipInfo.message` as description. Ignored when the test has started (runtime skip). `Feature.skip` starts its suite lazily                                                                                                                         |
| `test.failed`        | `onTestFailed`                  | no, async           | see below                                                                                                                                                                                                                                                                                                                                                |
| `test.after`         | `onTestEnd`                     | yes                 | guard: only for the open test (an After hook failure also sends it for tests that never started); finish `failedStep` and open meta-steps                                                                                                                                                                                                                |
| `suite.after`        | `onSuiteEnd`                    | yes                 | classify tests with no result (`reportUnfinishedTests`), then `finishSuite`: suite error log for unattached hook errors; no status unless one exists (ReportPortal derives it)                                                                                                                                                                           |
| `all.result`         | `onEnd`                         | no                  | finish `lazySuites` (safety net), then `finishLaunch` unless `launchId` is set                                                                                                                                                                                                                                                                           |
| `workers.result`     | `onWorkersEnd`                  | no                  | `finishLaunch`, status from `result.hasFailed`, unless `launchId`                                                                                                                                                                                                                                                                                        |

`test.failed` branches, in order:

1. **Hook failure** (`hookName` set, or no `tempId` for the helpers' own hooks): `onHookFailed` sets the launch FAILED and records the error in `SuiteState.hookFailures`. If a test of that suite is open and not reported, it is finished FAILED with the error. CodeceptJS fans out `test.failed` to every test with `hookName`, including passed ones; `reportedTests` ignores them.
2. **Runtime skip** (`test.pending`): `finishSkipped`: SKIPPED, no error log, launch untouched. Runtime skips never come through `test.skipped`.
3. **Normal failure**: error log (+ screenshot) on `failedStep`, else on the test; `finishTestItem(FAILED)`. `test.failed` carries the first attempt, so the item is the `runningAttempt`. The launch is FAILED only when `_currentRetry >= _retries` (the last attempt). `failedAttemptFinished` settles once ReportPortal has finished the item.

`suite.after` classification (`reportUnfinishedTests`): runtime-pending tests → SKIPPED; with a hook failure and no test started (BeforeSuite) the first test is FAILED with the hook error and the rest SKIPPED ("Skipped due to failure in hook"); with a hook failure, other started but unreported tests are finished SKIPPED; without one they get no result (debug log only). After/AfterSuite errors with no test to attach go to the suite as an error log and the suite is finished FAILED.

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
onWorkersBegin → sync subprocess POST         plugin constructed → config.launchId = RP_LAUNCH_ID
  /launch, mainLaunchId = id                  (set from the main process's env at spawn)
  shareLaunchId → RP_LAUNCH_ID  ───────────▶  onBegin → connect(): startLaunch({ id }) joins
  mainWorkersMode = true                      suites / tests / steps go into the shared launch
  recorder.add(connect) joins via
  { id: mainLaunchId }
onWorkersEnd → finishLaunch, status via       onEnd → skipped (launchId is set)
  result.hasFailed; mainWorkersMode = false
```

**Why a sync subprocess.** CodeceptJS 4 spawns workers synchronously right after
`workers.before` returns — before anything queued on the recorder runs. The main must
have POSTed `/launch` and exported `RP_LAUNCH_ID` by then so workers inherit it at
spawn. `src/sync-launch.ts` runs the existing async client in a Node subprocess
(`child_process.spawnSync`) to get a launch UUID without blocking Node's event loop
with a new HTTP library. Main's own `config.launchId` stays unset, so the usual
`!config.launchId` gates in `onWorkersEnd` / `onEnd` keep letting main finish the
launch while workers join via `RP_LAUNCH_ID` and never finish it.

**Why `mainWorkersMode`.** CodeceptJS 4 re-emits every worker's `suite.*` / `test.*`
/ `step.*` event on the main process's `event.dispatcher`. Without a guard the main's
plugin would start a duplicate item tree for every worker event. The flag gates every
non-worker handler (`onBegin`, `onSuiteBegin`, `onTestBegin`, `onStepBegin`, …) so
they early-return on the main under `run-workers`. v3 main never receives those
events, so the flag is a no-op there.

### Patterns in the code

- **Bind by method name.** Declaring `onX` is the subscription; `BaseReporter` looks it up in `EVENT_MAP`.
- **`recorder.add` queue.** Handlers push work onto CodeceptJS's promise chain so client calls run in event order.
- **`tempId` stamping.** RP temp IDs are written onto CodeceptJS objects (`suite.tempId`, `test.tempId`, `step.tempId`); later handlers read parents from them. `RpSuite` / `RpTest` / `RpStep` add these fields.
- **`ClientResponse` = `{ tempId, promise }`.** Client calls return a temp ID at once and send in the background; `.promise` is awaited only where a result matters (`connect`, failure logs, `finishLaunch`).
- **Validate before `super()`.** The constructor throws on missing `apiKey` / `endpoint` / `project` before any listener is bound.
- **Output wrapping.** `onBegin` replaces `output.log/debug/error` with versions that also call `addLog` (TRACE / DEBUG / ERROR).
- **`addLog` arrow property.** Stays bound when users take it off `codeceptjs.container.plugins('reportportal')`; logs to the current step, else the test (`stepObj` is cleared on step end).
- **Screenshot helper at import.** `helper` is picked once at module load: the last loaded helper from `screenshotHelpers`. It is the only module-level state.
- **State fields.** `rpClient`, `launchObj`, `suiteObj` / `testObj` / `stepObj`, `failedStep`, `launchStatus`, `currentTest` (attempt `testObj` was started for), `failedAttemptFinished` (finish of the last failed attempt; a retry starts after it), `reportedTests` (`WeakSet`; every finish goes through it, so no item is finished twice), `suiteStates` (`WeakMap` of `SuiteState`: hook failures, `anyStarted`, `lazy`, `finished`), `lazySuites` (`Feature.skip` suites not finished yet), `openMetaSteps` (meta-step levels the agent opened, outermost first), `itemMetadata` (pending attributes and description keyed by `tempId`, read in `finishTestItem` calls), `mainLaunchId` (UUID the main process pre-POSTed in `onWorkersBegin`; main's own `rpClient.startLaunch` passes it as `options.id` to join), `mainWorkersMode` (set on `workers.before`, cleared on `workers.result`; gates every non-worker handler on main so CodeceptJS 4's re-emitted worker events are ignored).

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
