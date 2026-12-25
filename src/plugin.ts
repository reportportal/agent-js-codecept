import * as fs from 'fs';
import * as path from 'path';
import createDebug from 'debug';
import RPClient from '@reportportal/client-javascript';
import {
  STATUSES,
  TEST_ITEM_TYPES,
  PREDEFINED_LOG_LEVELS,
  EVENTS,
} from '@reportportal/client-javascript/constants';
import type {
  ReportPortalConfig,
  StartLaunchOptions,
  StartLaunchResponse,
  StartTestItemResponse,
  StartTestItemOptions,
  FinishTestItemOptions,
  LogOptions,
  Attachment,
  ClientResponse,
} from '@reportportal/client-javascript/models';

import codeceptjsModule = require('codeceptjs');

import { BaseReporter } from './base-reporter';
import { resolveConfig, requiredFields, shareLaunchId } from './config';
import type { FullConfig } from './config';
import {
  snapshotMetaSteps,
  rpStatus,
  errorMessage,
  runningAttempt,
  skipReason,
  suiteCodeRef,
  testCodeRef,
  getAgentInfo,
  getSystemAttribute,
  isRecorderLog,
} from './utils';
import { ReportingApi as ReportingApiImpl } from './reportingApi';
import type {
  PluginConfig,
  RpTest,
  RpSuite,
  RpHook,
  RpStep,
  CodeceptError,
  CodeceptOutput,
  ScreenshotHelper,
  AddAttributesPayload,
  SetDescriptionPayload,
  SetTestCaseIdPayload,
  SetStatusPayload,
  AddLogPayload,
  ItemMetadata,
  WorkersResult,
  MetaStepSnapshot,
  OpenMetaStep,
  SuiteState,
  StartItemParams,
  ReportFailureParams,
  ReportSkippedParams,
} from './models';

const debug = createDebug('codeceptjs:reportportal');
const { event, recorder, config: codeceptConfig } = codeceptjsModule;
const container = codeceptjsModule.container as typeof codeceptjsModule.container & {
  share?: (data: Record<string, unknown>, options?: { local?: boolean }) => void;
  support?: (name: string) => unknown;
};
const output = codeceptjsModule.output as CodeceptOutput;
const store = codeceptjsModule.store as typeof codeceptjsModule.store & { outputDir?: string };

const LAUNCH_STATUS_KEY = 'RP_LAUNCH_STATUS';

const HOOK_SKIP_REASON = 'Skipped due to failure in hook';

const newSuiteState = (): SuiteState => ({
  hookFailures: [],
  anyStarted: false,
  lazy: false,
  finished: false,
});

const helpers = container.helpers() as Record<string, ScreenshotHelper>;
let helper: ScreenshotHelper | undefined;

const screenshotHelpers = ['WebDriver', 'Appium', 'Puppeteer', 'Playwright'];

for (const helperName of screenshotHelpers) {
  if (Object.keys(helpers).indexOf(helperName) > -1) {
    helper = helpers[helperName];
  }
}

class ReportPortalPlugin extends BaseReporter {
  private readonly config: FullConfig;

  private rpClient!: RPClient;

  private launchObj?: ClientResponse<StartLaunchResponse | StartLaunchOptions>;

  private suiteObj: ClientResponse<StartTestItemResponse> | null = null;

  private currentSuite: RpSuite | null = null;

  private readonly endedSuites: RpSuite[] = [];

  private readonly testFinishes: Promise<unknown>[] = [];

  private testObj: ClientResponse<StartTestItemResponse> | null = null;

  private currentTest: RpTest | null = null;

  private readonly reportedTests = new WeakSet<RpTest>();

  private failedAttemptFinished: Promise<unknown> = Promise.resolve();

  private readonly suiteStates = new WeakMap<RpSuite, SuiteState>();

  private readonly lazySuites = new Set<RpSuite>();

  private stepObj: ClientResponse<StartTestItemResponse> | null = null;

  private failedStep: RpStep | null = null;

  private launchStatus = STATUSES.PASSED;

  private openMetaSteps: OpenMetaStep[] = [];

  private itemMetadata = new Map<string, ItemMetadata>();

  constructor(config: PluginConfig) {
    const fullConfig = resolveConfig(config);

    for (const field of requiredFields) {
      if (!fullConfig[field]) {
        throw new Error(
          `ReportPortal config is invalid. Key ${field} is missing in config.\nRequired fields: ${requiredFields} `,
        );
      }
    }

    super();
    this.config = fullConfig;
    this.startLaunchOnBootstrapAll();
  }

  addLog = (data: LogOptions, file?: Attachment): void => {
    const obj = this.stepObj || this.testObj;
    if (obj) this.rpClient.sendLog(obj.tempId, data, file);
  };

  // Must be native async to be awaited
  private startLaunchOnBootstrapAll(): void {
    const options = codeceptConfig.get();
    const { bootstrapAll } = options;
    options.bootstrapAll = async () => {
      await bootstrapAll?.();
      await this.startSharedLaunch();
    };
  }

  private async startSharedLaunch(): Promise<void> {
    const launchId = await this.connect();
    shareLaunchId(launchId);
  }

  onWorkersBegin() {
    this.mainWorkersMode = true;
    // Custom scripts may skip bootstrapAll
    if (!this.launchObj) recorder.add(() => this.startSharedLaunch());
  }

  async onWorkersEnd(result: WorkersResult) {
    this.mainWorkersMode = false;
    if (this.config.launchId) return;
    this.launchStatus = result.hasFailed ? STATUSES.FAILED : STATUSES.PASSED;
    await this.finishLaunch();
  }

  async onBegin() {
    this.registerReportingApiListeners();

    await this.connect();
    output.print(
      `Writing results to ReportPortal: ${this.config.project} > ${this.config.endpoint}`,
    );

    const outputLog = output.log;
    const outputDebug = output.debug;
    const outputError = output.error;

    output.log = (message: string) => {
      outputLog(message);
      if (!isRecorderLog(message)) this.addLog({ level: PREDEFINED_LOG_LEVELS.TRACE, message });
    };

    output.debug = (message: string) => {
      outputDebug(message);
      this.addLog({ level: PREDEFINED_LOG_LEVELS.DEBUG, message });
    };

    output.error = (message: string) => {
      outputError(message);
      this.addLog({ level: PREDEFINED_LOG_LEVELS.ERROR, message });
    };
  }

  // Not queued: test.skipped needs suite.tempId
  onSuiteBegin(suite: RpSuite) {
    this.closeCurrentSuite();
    this.currentSuite = suite;
    this.finishEndedSuites();
    this.suiteStates.set(suite, newSuiteState());
    this.suiteObj = this.startSuite(suite);
  }

  onTestBegin(test: RpTest) {
    const suiteState = test.parent && this.suiteStates.get(test.parent);
    if (suiteState) suiteState.anyStarted = true;
    recorder.add(async () => {
      this.closeCurrentTest();
      const retry = (test._currentRetry || 0) > 0;
      // Finish the failed attempt before retrying
      if (retry) await this.failedAttemptFinished;
      this.openMetaSteps = [];
      this.stepObj = null;
      this.testObj = this.startTest(test, this.suiteObj?.tempId, retry);
      this.currentTest = test;
      this.failedStep = null;
    });
  }

  onStepBegin(step: RpStep) {
    // CodeceptJS may change MetaSteps later
    const metaSteps = snapshotMetaSteps(step.metaStep as RpStep | null | undefined);
    const title = step.toString().slice(0, 300);
    recorder.add(async () => {
      const parentId = this.startMetaSteps(metaSteps);
      this.stepObj = this.startTestItem({
        title,
        type: TEST_ITEM_TYPES.STEP,
        parentId,
      });
      if (this.stepObj) step.tempId = this.stepObj.tempId;
    });
  }

  onStepEnd(step: RpStep) {
    recorder.add(() => {
      const result = this.finishStep(step);
      if (this.stepObj && this.stepObj.tempId === step.tempId) this.stepObj = null;
      return result;
    });
  }

  onStepFailed(step: RpStep) {
    for (const metaStep of this.openMetaSteps) {
      metaStep.status = STATUSES.FAILED;
    }
    if (step && step.tempId) this.failedStep = step;
  }

  onStepPassed() {
    for (const metaStep of this.openMetaSteps) {
      metaStep.status = STATUSES.PASSED;
    }
    this.failedStep = null;
  }

  // Hook failures repeat for every test
  async onTestFailed(test: RpTest, err: CodeceptError, hookName?: string) {
    try {
      const attempt = runningAttempt(test);
      if (hookName) {
        await this.addHookFailure(test.parent, err);
      } else if (test.pending === true) {
        this.finishSkipped(attempt);
      } else if (!attempt.tempId) {
        // Helper hooks have no hookName
        await this.addHookFailure(test.parent, err);
      } else {
        if ((attempt._currentRetry || 0) >= (attempt._retries || 0)) {
          this.launchStatus = STATUSES.FAILED;
        }
        if (!this.reportedTests.has(attempt)) {
          const reported = this.reportFailure({ attempt, err });
          this.failedAttemptFinished = reported
            .then((finish) => finish.promise)
            .catch((error) => debug('failed attempt finish error: %O', error));
          this.testFinishes.push(this.failedAttemptFinished);
          await reported;
        }
      }
    } catch (error) {
      debug('test.failed handler error: %O', error);
    }
  }

  onTestPassed(test: RpTest) {
    const attempt = runningAttempt(test);
    if (!test.tempId || !attempt.tempId || this.reportedTests.has(attempt)) return;
    this.reportedTests.add(attempt);
    debug(`${attempt.tempId}: Test '${test.title}' passed.`);
    this.finishTest(attempt.tempId, {
      endTime: test.endTime || this.rpClient.helpers.now(),
      status: STATUSES.PASSED,
      ...this.consumeItemMetadata(attempt.tempId),
    });
  }

  onTestSkipped(test: RpTest) {
    try {
      // onTestFailed reports the runtime this.skip()
      if (runningAttempt(test).tempId) return;
      const suite = test.parent;
      if (!suite) return;
      if (!this.suiteStates.has(suite)) this.startLazySuite(suite);
      const suiteState = this.suiteStates.get(suite) as SuiteState;
      if (suiteState.finished || !suite.tempId) {
        debug(`Skipped test '${test.title}' has no open suite item`);
        return;
      }
      this.reportSkipped({ test, suiteTempId: suite.tempId, description: skipReason(test) });
      if (suiteState.lazy && (suite.tests || []).every((t) => this.reportedTests.has(t))) {
        this.finishSuite(suite);
      }
    } catch (error) {
      debug('test.skipped handler error: %O', error);
    }
  }

  onTestEnd(test: RpTest) {
    recorder.add(() => {
      if (!test.tempId || test.tempId !== this.testObj?.tempId) return;
      this.closeCurrentTest();
      this.itemMetadata.delete(test.tempId);
    });
  }

  private closeCurrentTest(): void {
    if (!this.testObj) return;
    debug(`closing ${this.openMetaSteps.length} metasteps for failed test`);
    if (this.failedStep) this.finishStep(this.failedStep);
    this.finishMetaSteps(0);
    this.stepObj = null;
    this.testObj = null;
    this.currentTest = null;
  }

  // Two Features in one file
  private closeCurrentSuite(): void {
    if (this.currentSuite) this.onSuiteEnd(this.currentSuite);
  }

  onSuiteEnd(suite: RpSuite) {
    if (this.currentSuite === suite) this.currentSuite = null;
    recorder.add(async () => {
      try {
        this.closeCurrentTest();
        await this.reportUnfinishedTests(suite);
        // CodeceptJS 4 kills workers after tests
        await this.waitForTestFinishes();
        // AfterSuite may still fail
        suite.endTime = suite.endTime || this.rpClient.helpers.now();
        if (this.suiteObj?.tempId === suite.tempId) this.suiteObj = null;
        this.endedSuites.push(suite);
      } catch (error) {
        debug('suite.after handler error: %O', error);
      }
    });
  }

  // CodeceptJS 4 reports AfterSuite failures here
  async onHookFailed(hook: RpHook) {
    if (hook.hookName !== 'AfterSuite' || !hook.err) return;
    try {
      await this.addHookFailure(hook.ctx?.test?.parent, hook.err);
    } catch (error) {
      debug('hook.failed handler error: %O', error);
    }
  }

  private finishEndedSuites(): Promise<unknown> {
    const suites = this.endedSuites.splice(0);
    return Promise.all(suites.map((suite) => this.finishSuite(suite))).catch((error) =>
      debug('suite finish error: %O', error),
    );
  }

  // Pool workers emit no all.result
  async onAllAfter() {
    await this.finishEndedSuites();
  }

  // CodeceptJS 4 exits after the recorder
  async onEnd() {
    if (!recorder.isRunning()) recorder.start();
    this.closeCurrentSuite();
    await recorder.add(() => this.finishRun());
  }

  private async finishRun() {
    debug('Finishing launch...');
    try {
      await this.finishEndedSuites();
      await Promise.all([...this.lazySuites].map((suite) => this.finishSuite(suite)));
      if (!this.config.launchId) await this.finishLaunch();
    } finally {
      this.removeReportingApiListeners();
    }
  }

  private async addHookFailure(suite: RpSuite | undefined, err: CodeceptError): Promise<void> {
    this.launchStatus = STATUSES.FAILED;
    const suiteState = suite && this.suiteStates.get(suite);
    if (!suiteState) return;
    let failure = suiteState.hookFailures.find((known) => known.err === err);
    if (!failure) {
      failure = { err, message: errorMessage(err), reported: false };
      suiteState.hookFailures.push(failure);
    }
    const open = this.currentTest;
    if (open && open.parent === suite && !this.reportedTests.has(open)) {
      failure.reported = true;
      await this.reportFailure({ attempt: open, err });
    }
  }

  private async reportFailure({
    attempt,
    err,
    failedStep = this.failedStep,
  }: ReportFailureParams): Promise<ClientResponse> {
    const testTempId = attempt.tempId as string;
    this.reportedTests.add(attempt);
    const message = errorMessage(err);
    const metadata = this.consumeItemMetadata(testTempId);

    if (failedStep && failedStep.tempId) {
      debug('Attaching screenshot & error to failed step');

      const screenshot = await this.attachScreenshot();

      await this.rpClient.sendLog(
        failedStep.tempId,
        {
          level: PREDEFINED_LOG_LEVELS.ERROR,
          message,
          time: failedStep.startTime,
        },
        screenshot,
      ).promise;
    }

    debug(`${testTempId}: Test '${attempt.title}' failed.`);

    if (!failedStep) {
      await this.rpClient.sendLog(testTempId, {
        level: PREDEFINED_LOG_LEVELS.ERROR,
        message,
      }).promise;
    }

    return this.finishTest(testTempId, {
      endTime: attempt.endTime || this.rpClient.helpers.now(),
      status: STATUSES.FAILED,
      message,
      ...metadata,
    } as FinishTestItemOptions);
  }

  private finishTest(tempId: string, options: FinishTestItemOptions): ClientResponse {
    const finish = this.rpClient.finishTestItem(tempId, options);
    this.testFinishes.push(finish.promise.catch((error) => debug('test finish error: %O', error)));
    return finish;
  }

  private async waitForTestFinishes(): Promise<void> {
    const finishes = this.testFinishes.splice(0);
    if (this.config.launchId) await Promise.all(finishes);
  }

  private finishSkipped(attempt: RpTest): void {
    if (!attempt.tempId || this.reportedTests.has(attempt)) return;
    this.reportedTests.add(attempt);
    debug(`${attempt.tempId}: Test '${attempt.title}' skipped.`);
    const description = skipReason(attempt);
    this.finishTest(attempt.tempId, {
      endTime: attempt.endTime || this.rpClient.helpers.now(),
      status: STATUSES.SKIPPED,
      ...(description && { description }),
      ...this.consumeItemMetadata(attempt.tempId),
    });
  }

  private reportSkipped({ test, suiteTempId, description }: ReportSkippedParams): void {
    const item = this.startTest(test, suiteTempId);
    if (!item) return;
    this.reportedTests.add(test);
    debug(`${item.tempId}: Test '${test.title}' skipped.`);
    this.finishTest(item.tempId, {
      endTime: this.rpClient.helpers.now(),
      status: STATUSES.SKIPPED,
      ...(description && { description }),
    });
  }

  private async reportUnfinishedTests(suite: RpSuite): Promise<void> {
    const suiteState = this.suiteStates.get(suite);
    if (!suiteState || suiteState.finished || !suite.tempId) return;
    const [hookFailure] = suiteState.hookFailures;
    let failFirst = Boolean(hookFailure) && !suiteState.anyStarted;
    for (const test of suite.tests || []) {
      if (this.reportedTests.has(test)) continue;
      if (test.pending) {
        this.reportSkipped({ test, suiteTempId: suite.tempId, description: skipReason(test) });
      } else if (!hookFailure) {
        debug(`Test '${test.title}' got no result`);
      } else if (failFirst && !test.tempId) {
        failFirst = false;
        hookFailure.reported = true;
        if (this.startTest(test, suite.tempId)) {
          await this.reportFailure({ attempt: test, err: hookFailure.err, failedStep: null });
        }
      } else if (test.tempId) {
        this.finishSkipped(test);
      } else {
        this.reportSkipped({ test, suiteTempId: suite.tempId, description: HOOK_SKIP_REASON });
      }
    }
  }

  private async finishSuite(suite: RpSuite): Promise<void> {
    const suiteState = this.suiteStates.get(suite);
    if (!suiteState || suiteState.finished) return;
    suiteState.finished = true;
    this.lazySuites.delete(suite);
    if (this.suiteObj && this.suiteObj.tempId === suite.tempId) this.suiteObj = null;
    const suiteTempId = suite.tempId;
    if (!suiteTempId) return;
    debug(`${suiteTempId}: Suite '${suite.title}' finished.`);

    const unreported = suiteState.hookFailures.filter((failure) => !failure.reported);
    for (const { message } of unreported) {
      await this.rpClient.sendLog(suiteTempId, {
        level: PREDEFINED_LOG_LEVELS.ERROR,
        message,
      }).promise;
    }

    this.rpClient.finishTestItem(suiteTempId, {
      ...(unreported.length && { status: STATUSES.FAILED }),
      endTime: suite.endTime || this.rpClient.helpers.now(),
      ...this.consumeItemMetadata(suiteTempId),
    });
  }

  private startLazySuite(suite: RpSuite): void {
    this.suiteStates.set(suite, { ...newSuiteState(), lazy: true });
    this.lazySuites.add(suite);
    this.startSuite(suite);
  }

  private async connect(): Promise<string | undefined> {
    this.launchObj = this.startLaunch();
    try {
      const launch = await this.launchObj.promise;
      return launch.id;
    } catch (err) {
      output.error("Can't connect to ReportPortal, exiting...");
      output.error(errorMessage(err as CodeceptError));
      process.exit(1);
    }
  }

  private startSuite(suite: RpSuite): ClientResponse<StartTestItemResponse> | null {
    const item = this.startTestItem({
      title: suite.title,
      type: TEST_ITEM_TYPES.TEST,
      codeRef: suiteCodeRef(suite),
    });
    if (item) suite.tempId = item.tempId;
    debug(`${item?.tempId}: Suite '${suite.title}' started.`);
    return item;
  }

  private startTest(
    test: RpTest,
    suiteTempId?: string,
    retry = false,
  ): ClientResponse<StartTestItemResponse> | null {
    const item = this.startTestItem({
      title: test.title,
      type: TEST_ITEM_TYPES.STEP,
      parentId: suiteTempId,
      hasStats: true,
      retry,
      codeRef: testCodeRef(test),
    });
    if (item) test.tempId = item.tempId;
    debug(`${item?.tempId}: Test '${test.title}' started.`);
    return item;
  }

  private startTestItem({
    title,
    type,
    parentId = null,
    hasStats = type !== TEST_ITEM_TYPES.STEP,
    retry = false,
    codeRef,
  }: StartItemParams): ClientResponse<StartTestItemResponse> | null {
    try {
      const options: StartTestItemOptions = {
        name: title,
        type,
        hasStats,
        ...(retry && { retry }),
        ...(codeRef && { codeRef }),
      };
      return this.rpClient.startTestItem(
        options,
        this.launchObj?.tempId as string,
        parentId as string,
      );
    } catch (error) {
      output.error(errorMessage(error));
      return null;
    }
  }

  private startLaunch(): ClientResponse<StartLaunchResponse | StartLaunchOptions> {
    this.rpClient = new RPClient(this.rpClientConfig(), getAgentInfo());
    return this.rpClient.startLaunch({
      id: this.config.launchId,
      ...this.launchStartOptions(),
    });
  }

  private rpClientConfig(): ReportPortalConfig {
    return {
      ...this.config,
      endpoint: this.config.endpoint as string,
      project: this.config.project as string,
    };
  }

  private launchStartOptions(): StartLaunchOptions {
    return {
      name: this.config.launch,
      description: this.config.description,
      attributes: [...this.config.attributes, getSystemAttribute()],
      rerun: this.config.rerun,
      rerunOf: this.config.rerunOf,
      mode: this.config.mode,
    };
  }

  private async attachScreenshot(): Promise<Attachment | undefined> {
    if (!helper) return undefined;

    const fileName = `${this.rpClient.helpers.now()}.png`;
    try {
      await helper.saveScreenshot(fileName);
    } catch (err) {
      output.error("Couldn't save screenshot");
      return undefined;
    }

    const outputDir = store?.outputDir ?? (global as { output_dir?: string }).output_dir;
    if (!outputDir) {
      output.error("Couldn't attach screenshot: output dir is unknown");
      return undefined;
    }
    const filePath = path.join(outputDir, fileName);
    const content = fs.readFileSync(filePath);
    fs.unlinkSync(filePath);

    return {
      name: 'failed.png',
      type: 'image/png',
      content,
    };
  }

  private async finishLaunch(): Promise<void> {
    try {
      const launchTempId = this.launchObj?.tempId as string;
      const shared = container.support?.(LAUNCH_STATUS_KEY);
      const metadata = this.consumeItemMetadata(launchTempId);
      const status: STATUSES =
        (typeof shared === 'string' && (shared as STATUSES)) ||
        metadata.status ||
        this.launchStatus;
      debug(`${launchTempId} Finished launch: ${status}`);
      const launch = this.rpClient.finishLaunch(launchTempId, { status });

      const response = await launch.promise;

      output.print(`Report #${response.number} saved:`, response.link);
      event.emit('reportportal.result', response);
    } catch (error) {
      console.log(error);
      debug(error);
    }
  }

  private startMetaSteps(metaSteps: MetaStepSnapshot[]): string | undefined {
    const open = this.openMetaSteps;
    // Repeated calls can share one object
    let kept = 0;
    while (
      kept < metaSteps.length &&
      kept < open.length &&
      metaSteps[kept].ref === open[kept].ref &&
      metaSteps[kept].key === open[kept].key
    ) {
      kept += 1;
    }
    this.finishMetaSteps(kept);

    for (const metaStep of metaSteps.slice(kept)) {
      const parentId = this.metaStepParentId();
      const metaStepObj = this.startTestItem({
        title: metaStep.title,
        type: TEST_ITEM_TYPES.STEP,
        parentId,
      });
      open.push({ ...metaStep, tempId: metaStepObj?.tempId });
      debug(`${metaStepObj?.tempId}: The meta-step '${metaStep.title}' is started.`);
    }

    return this.metaStepParentId();
  }

  private metaStepParentId(): string | undefined {
    const deepest = this.openMetaSteps[this.openMetaSteps.length - 1];
    return deepest?.tempId || this.testObj?.tempId;
  }

  private finishMetaSteps(depth: number): void {
    const open = this.openMetaSteps;
    while (open.length > depth) {
      const metaStep = open.pop() as OpenMetaStep;
      debug(`Finishing '${metaStep.title}' meta-step`);
      if (metaStep.tempId) {
        this.rpClient.finishTestItem(metaStep.tempId, {
          endTime: this.rpClient.helpers.now(),
          status: metaStep.status,
        });
      }
    }
  }

  private finishStep(step: RpStep | undefined | null): ClientResponse | undefined {
    if (!step) return undefined;
    if (!step.tempId) {
      debug(`WARNING: '${step.toString()}' step can't be closed, it has no tempId`);
      return undefined;
    }
    debug(`Finishing '${step.toString()}' step`);

    return this.rpClient.finishTestItem(step.tempId, {
      endTime: this.rpClient.helpers.now(),
      status: rpStatus(step.status),
    });
  }

  private registerReportingApiListeners(): void {
    this.removeReportingApiListeners();
    process.on(EVENTS.ADD_ATTRIBUTES, this.handleAddAttributes);
    process.on(EVENTS.SET_DESCRIPTION, this.handleSetDescription);
    process.on(EVENTS.SET_TEST_CASE_ID, this.handleSetTestCaseId);
    process.on(EVENTS.SET_STATUS, this.handleSetStatus);
    process.on(EVENTS.SET_LAUNCH_STATUS, this.handleSetLaunchStatus);
    process.on(EVENTS.ADD_LOG, this.handleAddLog);
    process.on(EVENTS.ADD_LAUNCH_LOG, this.handleAddLaunchLog);
  }

  private removeReportingApiListeners(): void {
    process.off(EVENTS.ADD_ATTRIBUTES, this.handleAddAttributes);
    process.off(EVENTS.SET_DESCRIPTION, this.handleSetDescription);
    process.off(EVENTS.SET_TEST_CASE_ID, this.handleSetTestCaseId);
    process.off(EVENTS.SET_STATUS, this.handleSetStatus);
    process.off(EVENTS.SET_LAUNCH_STATUS, this.handleSetLaunchStatus);
    process.off(EVENTS.ADD_LOG, this.handleAddLog);
    process.off(EVENTS.ADD_LAUNCH_LOG, this.handleAddLaunchLog);
  }

  private readonly handleAddAttributes = (payload: AddAttributesPayload): void => {
    try {
      if (!payload || !Array.isArray(payload.attributes)) {
        debug('rp:addAttributes ignored: payload.attributes is not an array');
        return;
      }

      const targetMetadata = this.getOrCreateTargetMetadata(payload.suite);
      if (!targetMetadata) {
        debug('rp:addAttributes ignored: no open test or suite');
        return;
      }

      targetMetadata.attributes = (targetMetadata.attributes || []).concat(payload.attributes);
    } catch (err) {
      debug('rp:addAttributes handler error: %O', err);
    }
  };

  private readonly handleSetDescription = (payload: SetDescriptionPayload): void => {
    try {
      if (!payload || typeof payload.text !== 'string') {
        debug('rp:setDescription ignored: payload.text is not a string');
        return;
      }

      const targetMetadata = this.getOrCreateTargetMetadata(payload.suite);
      if (!targetMetadata) {
        debug('rp:setDescription ignored: no open test or suite');
        return;
      }

      targetMetadata.description = payload.text;
    } catch (err) {
      debug('rp:setDescription handler error: %O', err);
    }
  };

  private readonly handleSetTestCaseId = (payload: SetTestCaseIdPayload): void => {
    try {
      if (!payload || typeof payload.testCaseId !== 'string') {
        debug('rp:setTestCaseId ignored: payload.testCaseId is not a string');
        return;
      }

      const targetMetadata = this.getOrCreateTargetMetadata(payload.suite);
      if (!targetMetadata) {
        debug('rp:setTestCaseId ignored: no open test or suite');
        return;
      }

      targetMetadata.testCaseId = payload.testCaseId;
    } catch (err) {
      debug('rp:setTestCaseId handler error: %O', err);
    }
  };

  private readonly handleSetStatus = (payload: SetStatusPayload): void => {
    try {
      if (!payload || typeof payload.status !== 'string') {
        debug('rp:setStatus ignored: payload.status is not a string');
        return;
      }

      const targetMetadata = this.getOrCreateTargetMetadata(payload.suite);
      if (!targetMetadata) {
        debug('rp:setStatus ignored: no open test or suite');
        return;
      }

      targetMetadata.status = payload.status;
    } catch (err) {
      debug('rp:setStatus handler error: %O', err);
    }
  };

  private readonly handleSetLaunchStatus = (status: STATUSES): void => {
    try {
      if (typeof status !== 'string') {
        debug('rp:setLaunchStatus ignored: status is not a string');
        return;
      }

      const launchTempId = this.launchObj?.tempId;
      if (!launchTempId) {
        debug('rp:setLaunchStatus ignored: launch not started');
        return;
      }

      this.getOrCreateMetadata(launchTempId).status = status;
      container.share?.({ [LAUNCH_STATUS_KEY]: status });
    } catch (err) {
      debug('rp:setLaunchStatus handler error: %O', err);
    }
  };

  private readonly handleAddLog = (payload: AddLogPayload): void => {
    try {
      if (!payload || !payload.log || typeof payload.log !== 'object') {
        debug('rp:addLog ignored: payload.log is not an object');
        return;
      }

      const tempId = this.logTargetTempId(payload.suite);
      if (!tempId) {
        debug('rp:addLog ignored: no open suite, step or test');
        return;
      }

      this.rpClient.sendLog(tempId, payload.log, payload.log.file);
    } catch (err) {
      debug('rp:addLog handler error: %O', err);
    }
  };

  private readonly handleAddLaunchLog = (log: LogOptions): void => {
    try {
      if (!log || typeof log !== 'object') {
        debug('rp:addLaunchLog ignored: payload is not an object');
        return;
      }

      const launchTempId = this.launchObj?.tempId;
      if (!launchTempId) {
        debug('rp:addLaunchLog ignored: launch not started');
        return;
      }

      this.rpClient.sendLog(launchTempId, log, log.file);
    } catch (err) {
      debug('rp:addLaunchLog handler error: %O', err);
    }
  };

  private logTargetTempId(suite?: string): string | undefined {
    if (suite) return this.suiteObj?.tempId;
    return this.stepObj?.tempId || this.testObj?.tempId;
  }

  private getOrCreateMetadata(tempId: string): ItemMetadata {
    let metadata = this.itemMetadata.get(tempId);
    if (!metadata) {
      metadata = {};
      this.itemMetadata.set(tempId, metadata);
    }
    return metadata;
  }

  private getOrCreateTargetMetadata(suite?: string): ItemMetadata | null {
    const tempId = suite ? this.suiteObj?.tempId : this.testObj?.tempId;
    return tempId ? this.getOrCreateMetadata(tempId) : null;
  }

  private consumeItemMetadata(tempId: string): Partial<FinishTestItemOptions> {
    const metadata = this.itemMetadata.get(tempId);
    if (!metadata) return {};

    this.itemMetadata.delete(tempId);
    const { attributes, description, testCaseId, status } = metadata;

    return {
      ...(attributes?.length && { attributes }),
      ...(description && { description }),
      ...(testCaseId && { testCaseId }),
      ...(status && { status }),
    };
  }
}

function plugin(config: PluginConfig): ReportPortalPlugin {
  return new ReportPortalPlugin(config);
}

// eslint-disable-next-line @typescript-eslint/no-namespace
namespace plugin {
  // eslint-disable-next-line import/prefer-default-export, @typescript-eslint/no-shadow
  export const ReportingApi = ReportingApiImpl;
}

export = plugin;
