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
  StartLaunchOptions,
  StartLaunchResponse,
  StartTestItemResponse,
  FinishTestItemOptions,
  LogOptions,
  Attachment,
  ClientResponse,
} from '@reportportal/client-javascript/models';

import { BaseReporter } from './base-reporter';
import { resolveConfig, requiredFields, shareLaunchId } from './config';
import {
  snapshotMetaSteps,
  rpStatus,
  errorMessage,
  workersFailed,
  runningAttemptTempId,
} from './utils';
import { ReportingApi as ReportingApiImpl } from './reportingApi';
import type {
  PluginConfig,
  FullConfig,
  RpTest,
  RpSuite,
  RpStep,
  CodeceptError,
  CodeceptOutput,
  ScreenshotHelper,
  AddAttributesPayload,
  SetDescriptionPayload,
  ItemMetadata,
  WorkersResult,
  MetaStepSnapshot,
  OpenMetaStep,
} from './models';

const debug = createDebug('codeceptjs:reportportal');
const { event, recorder, container } = codeceptjs;
const output = codeceptjs.output as CodeceptOutput;

const helpers = container.helpers() as Record<string, ScreenshotHelper>;
let helper: ScreenshotHelper | undefined;

const screenshotHelpers = [
  'WebDriver',
  'Protractor',
  'Appium',
  'Nightmare',
  'Puppeteer',
  'TestCafe',
  'Playwright',
];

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

  private testObj: ClientResponse<StartTestItemResponse> | null = null;

  private stepObj: ClientResponse<StartTestItemResponse> | null = null;

  private failedStep: RpStep | null = null;

  private launchStatus = STATUSES.PASSED;

  // Outermost first.
  private openMetaSteps: OpenMetaStep[] = [];

  // Keyed by test item tempId (tests and suites).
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
  }

  addLog = (data: LogOptions, file?: Attachment): void => {
    const obj = this.stepObj || this.testObj;
    if (obj) this.rpClient.sendLog(obj.tempId, data, file);
  };

  onWorkersBegin() {
    recorder.add(async () => {
      const launchId = await this.connect();
      shareLaunchId(launchId);
    });
  }

  async onWorkersEnd(result: WorkersResult) {
    if (this.config.launchId) return;
    this.launchStatus = workersFailed(result) ? STATUSES.FAILED : STATUSES.PASSED;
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
      this.addLog({ level: PREDEFINED_LOG_LEVELS.TRACE, message });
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

  onSuiteBegin(suite: RpSuite) {
    recorder.add(async () => {
      this.suiteObj = this.startTestItem(suite.title, TEST_ITEM_TYPES.TEST);
      debug(`${this.suiteObj?.tempId}: The suiteId '${suite.title}' is started.`);
      if (this.suiteObj) suite.tempId = this.suiteObj.tempId;
    });
  }

  onTestBegin(test: RpTest) {
    recorder.add(async () => {
      if ((test._retries || 0) > 0) {
        if ((test._currentRetry || 0) > 0) {
          test.retriedTitle = `${test.title} [⟳${test._currentRetry}]`;
        }
      }
      this.openMetaSteps = [];
      this.stepObj = null;
      this.testObj = this.startTestItem(
        test.retriedTitle || test.title,
        TEST_ITEM_TYPES.STEP,
        this.suiteObj?.tempId,
        true,
      );
      if (this.testObj) test.tempId = this.testObj.tempId;
      this.failedStep = null;
      debug(`${this.testObj?.tempId}: The testId '${test.title}' is started.`);
    });
  }

  onStepBegin(step: RpStep) {
    // Read now, not in the recorder task: by then later calls may have mutated the MetaSteps.
    const metaSteps = snapshotMetaSteps(step.metaStep as RpStep | null | undefined);
    const title = step.toString().slice(0, 300);
    recorder.add(async () => {
      const parentId = this.startMetaSteps(metaSteps);
      this.stepObj = this.startTestItem(title, TEST_ITEM_TYPES.STEP, parentId);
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

  async onTestFailed(test: RpTest, err: CodeceptError) {
    this.launchStatus = STATUSES.FAILED;
    // Next test resets it.
    const { failedStep } = this;
    const message = errorMessage(err);
    const testTempId = runningAttemptTempId(test);
    const metadata = testTempId ? this.consumeItemMetadata(testTempId) : {};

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

    if (!testTempId) return;

    debug(`${testTempId}: Test '${test.title}' failed.`);

    if (!failedStep) {
      await this.rpClient.sendLog(testTempId, {
        level: PREDEFINED_LOG_LEVELS.ERROR,
        message,
      }).promise;
    }

    this.rpClient.finishTestItem(testTempId, {
      endTime: test.endTime || this.rpClient.helpers.now(),
      status: STATUSES.FAILED,
      message,
      ...metadata,
    } as FinishTestItemOptions);
  }

  onTestPassed(test: RpTest) {
    const testTempId = runningAttemptTempId(test);
    if (!testTempId) return;
    debug(`${testTempId}: Test '${test.title}' passed.`);
    this.rpClient.finishTestItem(testTempId, {
      endTime: test.endTime || this.rpClient.helpers.now(),
      status: STATUSES.PASSED,
      ...this.consumeItemMetadata(testTempId),
    });
  }

  onTestEnd() {
    recorder.add(async () => {
      debug(`closing ${this.openMetaSteps.length} metasteps for failed test`);
      if (this.failedStep) await this.finishStep(this.failedStep);
      this.finishMetaSteps(0);
      if (this.testObj) this.itemMetadata.delete(this.testObj.tempId);
      this.stepObj = null;
      this.testObj = null;
    });
  }

  onSuiteEnd(suite: RpSuite) {
    recorder.add(async () => {
      debug(`${suite.tempId}: Suite '${suite.title}' finished.`);
      const suiteTempId = suite.tempId as string;
      const result = this.rpClient.finishTestItem(suiteTempId, {
        // No status: ReportPortal derives it from the children.
        endTime: suite.endTime || this.rpClient.helpers.now(),
        ...this.consumeItemMetadata(suiteTempId),
      });
      this.suiteObj = null;
      return result;
    });
  }

  async onEnd() {
    debug('Finishing launch...');
    try {
      if (!this.config.launchId) await this.finishLaunch();
    } finally {
      this.removeReportingApiListeners();
    }
  }

  private async connect(): Promise<string | undefined> {
    this.launchObj = this.startLaunch();
    try {
      const launch = await this.launchObj.promise;
      return launch.id;
    } catch (err) {
      output.error("Can't connect to ReportPortal, exiting...");
      output.error(errorMessage(err));
      process.exit(1);
    }
  }

  private startTestItem(
    testTitle: string,
    method: TEST_ITEM_TYPES,
    parentId: string | null | undefined = null,
    stats: boolean | null = null,
  ): ClientResponse<StartTestItemResponse> | null {
    try {
      const hasStats = stats || method !== TEST_ITEM_TYPES.STEP;
      return this.rpClient.startTestItem(
        { name: testTitle, type: method, hasStats },
        this.launchObj?.tempId as string,
        parentId as string,
      );
    } catch (error) {
      output.error(errorMessage(error));
      return null;
    }
  }

  private startLaunch(
    suiteTitle?: string,
  ): ClientResponse<StartLaunchResponse | StartLaunchOptions> {
    this.rpClient = new RPClient({
      apiKey: this.config.apiKey,
      endpoint: this.config.endpoint as string,
      project: this.config.project as string,
      launch: this.config.launch,
      debug: this.config.debug,
      restClientConfig: this.config.restClientConfig,
    });

    const options: StartLaunchOptions = {
      id: this.config.launchId,
      name: this.config.launch || suiteTitle,
      description: this.config.description,
      attributes: this.config.attributes,
      rerun: this.config.rerun,
      rerunOf: this.config.rerunOf,
      mode: this.config.mode,
    };

    return this.rpClient.startLaunch(options);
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

    const content = fs.readFileSync(path.join(output_dir, fileName));
    fs.unlinkSync(path.join(output_dir, fileName));

    return {
      name: 'failed.png',
      type: 'image/png',
      content,
    };
  }

  private async finishLaunch(): Promise<void> {
    try {
      debug(`${this.launchObj?.tempId} Finished launch: ${this.launchStatus}`);
      const launch = this.rpClient.finishLaunch(this.launchObj?.tempId as string, {
        status: this.launchStatus,
      });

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
    // Identity alone merges calls of a MetaStep shared across calls (3.6 page objects,
    // custom actor steps); content alone merges identical calls of distinct MetaSteps (3.7).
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
      const metaStepObj = this.startTestItem(metaStep.title, TEST_ITEM_TYPES.STEP, parentId, false);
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
  }

  private removeReportingApiListeners(): void {
    process.off(EVENTS.ADD_ATTRIBUTES, this.handleAddAttributes);
    process.off(EVENTS.SET_DESCRIPTION, this.handleSetDescription);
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

      targetMetadata.attributes = targetMetadata.attributes.concat(payload.attributes);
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

  private getOrCreateTargetMetadata(suite?: string): ItemMetadata | null {
    const tempId = suite ? this.suiteObj?.tempId : this.testObj?.tempId;
    if (!tempId) return null;

    let metadata = this.itemMetadata.get(tempId);
    if (!metadata) {
      metadata = { attributes: [] };
      this.itemMetadata.set(tempId, metadata);
    }
    return metadata;
  }

  private consumeItemMetadata(tempId: string): Partial<FinishTestItemOptions> {
    const metadata = this.itemMetadata.get(tempId);
    if (!metadata) return {};

    this.itemMetadata.delete(tempId);

    const finishOptions: Partial<FinishTestItemOptions> = {};
    if (metadata.attributes.length) {
      finishOptions.attributes = metadata.attributes;
    }
    if (metadata.description) {
      finishOptions.description = metadata.description;
    }
    return finishOptions;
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
