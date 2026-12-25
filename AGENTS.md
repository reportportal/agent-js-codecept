# AGENTS.md

`@reportportal/agent-js-codecept`: a **CodeceptJS plugin** (not a reporter) that reports runs to ReportPortal via `@reportportal/client-javascript`. TypeScript → CommonJS; Node >= 16 (v4 users need Node >= 22.12 for `require()` of ESM); CodeceptJS >= 3.7.5 < 5; Jest.

See `DEV_GUIDE.md` for event flow, item tree, `run-workers` lifecycle, and code patterns.

## Commands

| Task       | Command                                                                                          |
| ---------- | ------------------------------------------------------------------------------------------------ |
| Install    | `npm install` (`package-lock.json` is gitignored)                                                |
| Build      | `npm run build` (cleans `build/`, runs `tsc`)                                                    |
| Lint       | `npm run lint` (ESLint over `src/`, `__tests__/`)                                                |
| Format     | `npm run format:check`; fix with `npx prettier --write <files>`                                  |
| Test       | `npm test`; one file `npx jest __tests__/config.test.js`; one test `-t "<name>"`                 |
| E2E        | `cd e2e && npm install && npm test` (needs `RP_*` in `e2e/.env`; reports to a real ReportPortal) |
| Code graph | `npm run codegraph` (sync), `-- --force` (rebuild)                                               |

CI (`.github/workflows/CI-pipeline.yml`, Node 24): `npm install` → `npm audit --audit-level=high --omit=dev` → build → lint → format:check → test. E2E runs separately in `.github/workflows/e2e.yml` (see `DEV_GUIDE.md` → E2E tests). `release.yml` and `publish.yml` release from `master` (see `DEV_GUIDE.md` → Release).

## Rules & gotchas

**Event handlers**

- Declare handlers as `on*` methods (`BaseReporter` auto-binds via `EVENT_MAP`); a new event also needs an `EVENT_MAP` entry and a name in `makeCodeceptStub`.
- Wrap async work in `recorder.add(...)`; client calls outside the recorder run out of order.
- Never throw from a handler; catch and log. A throw fails the user's run.
- Log plugin diagnostics via `debug` (`codeceptjs:reportportal`), never `output.*` (`onBegin` wraps `output.log/debug/error` to send ReportPortal logs).

**State & lifecycle**

- `codeceptjs` is imported via `require('codeceptjs')` at module top (works on v3 and v4). Don't add code that runs before that module is resolvable.
- Keep runtime state in instance fields; no new module-level state (the screenshot `helper` picked at import is the one exception).
- RP `tempId`s are stamped onto CodeceptJS objects (`suite.tempId`, `test.tempId`, `step.tempId`). Client calls return `{ tempId, promise }`; await `.promise` only where the result matters (`connect`, failure logs, `finishLaunch`).
- Validate required config (`apiKey`, `endpoint`, `project`) in the constructor before `super()`.
- `connect()` calls `process.exit(1)` if the launch can't start; add no side effects on that path.
- The launch of `run-workers` starts in the wrapped `bootstrapAll`. Keep the wrapper a native `async` function and the `tsconfig.json` target at ES2017 or higher: older CodeceptJS awaits only native ones.
- Under `run-workers`, the main process owns the launch and shares `RP_LAUNCH_ID` via `shareLaunchId`; workers join and never finish it. Keep `launchId` / `RP_LAUNCH_ID` reads (`startLaunch`, `onEnd`, `onWorkersEnd`) and `shareLaunchId` in sync — a user-supplied launch is never finished.

**Known traps**

- CodeceptJS shares and mutates `MetaStep` objects between scheduling and execution: snapshot the chain in `onStepBegin` (`snapshotMetaSteps`). Reuse an open level only for the same object and the same key; never store state on `MetaStep` objects. Change only with tests.
- `test.passed` / `test.failed` carry the first attempt; use `runningAttempt(test)` for the retry that runs.
- Hook failures fan out `test.failed` with `hookName` to every test, passed ones included; an `After` failure also sends `test.after` for tests that never started. Before 3.7.4, `After` / `AfterSuite` failures send no `test.failed` (the reason for the floor).
- Retries: every attempt keeps `test.title` (ReportPortal joins retries by name); attempts after the first start with `retry: true`, and only after `failedAttemptFinished` (ReportPortal detaches the previous attempt when the retry starts).
- Finish tests with `finishTest`, not `rpClient.finishTestItem`: a worker waits for these requests before CodeceptJS 4 terminates it.
- Two `Feature`s in one file: CodeceptJS sends no `test.after` / `suite.after` for the first one; `closeCurrentTest` / `closeCurrentSuite` do it.
- Every item finish goes through `reportedTests`, so no item is finished twice.
- `onSuiteBegin` must stay synchronous: `test.skipped` needs `suite.tempId`.
- Runtime `this.skip()` is finished in `test.failed` (`test.pending`), not `test.skipped`.
- `recorder.add` is a no-op when the recorder isn't running (`Feature.skip`): do that work synchronously.
- Use `errorMessage(err)` for error text: CodeceptJS assertion errors may lack `stack`.
- `attachScreenshot` reads `store.outputDir` (CodeceptJS 4) with `global.output_dir` as a fallback.
- Import the client via subpaths (`@reportportal/client-javascript/constants`, `/models`).

## Public contract

Users depend on these. Ask before changing any, and update `README.md` in the same change.

- `src/index.ts` uses `export = plugin` so `require()` returns the factory (`export default` breaks loading; guarded by `__tests__/exports.test.js`).
- Config resolves explicit value → `RP_*` env var → default; empty string = unset. Options (including `skippedIsNotIssue`, no env var, default `false`) are part of the contract. Removed `token` / `projectName` / `launchName` aliases stay removed.
- Public API (`README.md` → Plugin API): `addLog` arrow property on the plugin instance (`codeceptjs.container.plugins('reportportal')`) and the `reportportal.result` event.
- `package.json`: `main: build/index.js`, `engines.node >=16`, `peerDependencies.codeceptjs >=3.7.5 <5`, scripts.

## Tests

- `ts-jest` preset; files match `__tests__/**/*.test.{ts,js}`. Every `src/` change comes with a test.
- Plugin tests: `jest.resetModules()`, `jest.doMock('codeceptjs', () => stub)`, mock `@reportportal/client-javascript`, `require('../src')`. Reuse `makeCodeceptStub` / `makeRpClientImpl` from `__tests__/exports.test.js`.
- The stub's `recorder.add` runs synchronously; fire events through the stub's `handlers` map.
- Test `src/utils.ts` and `src/config.ts` directly, without the stub. Never hit a real ReportPortal from the unit tests in `__tests__/`; `e2e/` intentionally does and is not part of `npm test`.

## Code graph

When `codegraph` MCP tools are available (`.codegraph/`, gitignored), prefer `codegraph_explore` before reading or editing symbols and check dependents. If results don't match disk, resync with `npm run codegraph` (`-- --force` to rebuild).

## Boundaries

**Always**

- Run `npm run lint`, `npm run format:check`, `npm run build`, and `npm test` before calling a change done.
- Update `README.md` when a user-facing option, env var, or default changes.
- Optional, not required for every change: run the e2e suite when changing reporting behavior.

**Ask first**

- Any [public contract](#public-contract) change.
- Adding, removing, or upgrading a dependency (runtime deps must pass `npm audit`).
- Editing `CHANGELOG.md`. Add new entries as a separate block at the top, without a version heading; never change existing lines.
- Changing `VERSION`, `version_fragment` or the release workflows (see `DEV_GUIDE.md` → Release).

**Never**

- Read, print, or commit `.env*` files (ReportPortal credentials).
- Commit `build/`, `package-lock.json`, or CodeceptJS run output (screenshots).
- Report `step.args` or other raw `secret()` values; `step.toString()` is already masked.
- Copy code from `codeceptjs-rphelper` (third-party MIT).
- Edit `.github/CHANGELOG.md` (dead since 2019), put contributor notes in `README.md`, run `npm publish`, or set the version in `package.json` (`release.yml` does it).
