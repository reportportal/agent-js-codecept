### Added
* CodeceptJS 4.x versions support (Node.js `>=22.12` is required for CodeceptJS 4).
* `ReportingApi` with the methods for attributes, description, test case id, statuses and logs of tests, suites and launch.
* `@reportportal/agent-js-codecept/reportingApi` entry point, to import `ReportingApi` without loading the plugin.
* Code reference and test case id reporting for suites and tests.
* `skippedIsNotIssue` option.
* `headers`, `launchUuidPrint`, `launchUuidPrintOutput` and `isLaunchMergeRequired` options, passed to the ReportPortal client.
* TypeScript type definitions.

### Changed
* **Breaking change** Drop support of CodeceptJS below 3.7.5. The version [0.2.4](https://www.npmjs.com/package/@reportportal/agent-js-codecept/v/0.2.4) is the latest that supports it.
* **Breaking change** Screenshots on failure are no longer taken with the `Protractor`, `Nightmare` and `TestCafe` helpers. The version [0.2.4](https://www.npmjs.com/package/@reportportal/agent-js-codecept/v/0.2.4) is the latest that supports them.
* `run-workers` starts the shared launch in the `bootstrapAll` hook. Custom scripts must call `workers.bootstrapAll()` before `workers.run()`.

### Fixed
* Retried tests are reported as retries of one test.
* Skipped tests reporting, including `Feature.skip`, `Scenario.todo` and `this.skip()`.
* `BeforeSuite`, `Before`, `After` and `AfterSuite` hook failures reporting.

### Added
* `apiKey` option — primary authentication key (replaces the deprecated `token`).
* `restClientConfig` option — opaque passthrough to the ReportPortal HTTP
  client enabling proxy, timeout, retry, and custom header configuration.
* Environment-variable fallbacks: `RP_API_KEY`, `RP_ENDPOINT`, `RP_PROJECT`,
  `RP_LAUNCH`. Resolution precedence is: explicit config → env var → default.
  An empty string is treated as unset.
* `run-workers` reports all workers into one launch, started and finished by the
  main process. Use `--suites` to keep each suite in one worker.
* `launchId` option (`RP_LAUNCH_ID` env var) — report into an existing launch,
  which the agent does not finish.
* Google Analytics improvements.

### Changed
* Bumped `@reportportal/client-javascript` to `~5.6.0`.
* Bumped `engines.node` to `>=16` (client 5.6 drops Node 14).
* `debug` and `lodash.clonedeep` are now declared under `dependencies`
  (previously resolved via transitive hoisting).
* The default configuration object is no longer mutated across invocations.
* Suites are finished without a status; ReportPortal calculates it from their
  children.

### Breaking changes
* Requires CodeceptJS `>=3.6.0` (`peerDependencies`).
* Old option names are no longer supported:
  * `token` → use `apiKey`
  * `projectName` → use `project`
  * `launchName` → use `launch`
  * `launchDescription` → use `description`
  * `launchAttributes` → use `attributes`
* `attributes` now defaults to `[]`.
* Required fields reported by configuration validation are now `apiKey`,
  `endpoint`, `project`.

# 0.2.3

* added `reportportal.result` event to notify when report was created

# 0.2.0

* Added debug messages logs
* Added public API for sending custom logs

# 0.1.0

* Added implementation for nested steps
* Gherkin support
* Migrated from [PeterNgTr/codeceptjs-rphelper](https://github.com/PeterNgTr/codeceptjs-rphelper)