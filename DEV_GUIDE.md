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
