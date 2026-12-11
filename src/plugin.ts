import * as fs from 'fs';
import * as path from 'path';
import createDebug from 'debug';
import deepClone from 'lodash.clonedeep';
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
import { metaStepsToArray, isEqualMetaStep, rpStatus, errorMessage } from './utils';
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
  FinishOverrides,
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

  private currentMetaSteps: RpStep[] = [];

  // Keyed by RP tempId so a still-finishing failed test (screenshot upload, error log)
  // does not have its overrides stomped by the next test's `test.before`.
  private testOverrides = new Map<string, FinishOverrides>();

  private suiteOverrides = new Map<string, FinishOverrides>();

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

    process.on(EVENTS.ADD_ATTRIBUTES, this.handleAddAttributes);
    process.on(EVENTS.SET_DESCRIPTION, this.handleSetDescription);
  }

  private readonly handleAddAttributes = (payload: AddAttributesPayload): void => {
    try {
      if (!payload || !Array.isArray(payload.attributes)) {
        debug('rp:addAttributes ignored: payload.attributes is not an array');
        return;
      }
      if (payload.suite) {
        const entry = this.suiteOverrides.get(payload.suite) ?? { attributes: [] };
        entry.attributes = entry.attributes.concat(payload.attributes);
        this.suiteOverrides.set(payload.suite, entry);
        return;
      }
      const tempId = this.testObj?.tempId;
      if (!tempId) {
        debug('rp:addAttributes ignored: no open test');
        return;
      }
      const entry = this.testOverrides.get(tempId) ?? { attributes: [] };
      entry.attributes = entry.attributes.concat(payload.attributes);
      this.testOverrides.set(tempId, entry);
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
      if (payload.suite) {
        const entry = this.suiteOverrides.get(payload.suite) ?? { attributes: [] };
        entry.description = payload.text;
        this.suiteOverrides.set(payload.suite, entry);
        return;
      }
      const tempId = this.testObj?.tempId;
      if (!tempId) {
        debug('rp:setDescription ignored: no open test');
        return;
      }
      const entry = this.testOverrides.get(tempId) ?? { attributes: [] };
      entry.description = payload.text;
      this.testOverrides.set(tempId, entry);
    } catch (err) {
      debug('rp:setDescription handler error: %O', err);
    }
  };

  private unregisterRpListeners(): void {
    process.off(EVENTS.ADD_ATTRIBUTES, this.handleAddAttributes);
    process.off(EVENTS.SET_DESCRIPTION, this.handleSetDescription);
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

  async onWorkersEnd(result: CodeceptJS.Result) {
    try {
      if (this.config.launchId) return;
      this.launchStatus = result.hasFailed ? STATUSES.FAILED : STATUSES.PASSED;
      await this.finishLaunch();
    } finally {
      this.unregisterRpListeners();
    }
  }

  async onBegin() {
    // Idempotent re-attach: covers pool-mode reuse and re-adds after a prior `onEnd`.
    this.unregisterRpListeners();
    process.on(EVENTS.ADD_ATTRIBUTES, this.handleAddAttributes);
    process.on(EVENTS.SET_DESCRIPTION, this.handleSetDescription);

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
      this.currentMetaSteps = [];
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
    recorder.add(async () => {
      const parent = await this.startMetaSteps(step);
      this.stepObj = this.startTestItem(
        step.toString().slice(0, 300),
        TEST_ITEM_TYPES.STEP,
        parent.tempId,
      );
      if (this.stepObj) step.tempId = this.stepObj.tempId;
    });
  }

  onStepEnd(step: RpStep) {
    recorder.add(() => this.finishStep(step));
  }

  onStepFailed(step: RpStep) {
    for (const metaStep of this.currentMetaSteps) {
      if (metaStep) metaStep.status = STATUSES.FAILED;
    }
    if (step && step.tempId) this.failedStep = step;
  }

  onStepPassed() {
    for (const metaStep of this.currentMetaSteps) {
      metaStep.status = STATUSES.PASSED;
    }
    this.failedStep = null;
  }

  async onTestFailed(test: RpTest, err: CodeceptError) {
    this.launchStatus = STATUSES.FAILED;
    // Next test resets it.
    const { failedStep } = this;
    const message = errorMessage(err);

    let retriedTempId: string | undefined;
    if (
      test.ctx &&
      test.ctx.test &&
      test.ctx.test.retriedTitle &&
      (test.ctx.test._currentRetry || 0) > 0
    ) {
      debug('Retried run of test');
      retriedTempId = test.ctx.test.tempId;
    }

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

    if (!test.tempId) return;
    const testTempId = retriedTempId ? retriedTempId : test.tempId;

    debug(`${testTempId}: Test '${test.title}' failed.`);

    if (!failedStep) {
      await this.rpClient.sendLog(testTempId, {
        level: PREDEFINED_LOG_LEVELS.ERROR,
        message,
      }).promise;
    }

    const overrides = this.testOverrides.get(testTempId);
    this.rpClient.finishTestItem(testTempId, {
      endTime: test.endTime || this.rpClient.helpers.now(),
      status: STATUSES.FAILED,
      message,
      ...(overrides?.attributes.length ? { attributes: overrides.attributes } : {}),
      ...(overrides?.description !== undefined ? { description: overrides.description } : {}),
    } as FinishTestItemOptions);
    this.testOverrides.delete(testTempId);
  }

  onTestPassed(test: RpTest) {
    debug(`${test.tempId}: Test '${test.title}' passed.`);
    const tempId = test.tempId as string;
    const overrides = this.testOverrides.get(tempId);
    this.rpClient.finishTestItem(tempId, {
      endTime: test.endTime || this.rpClient.helpers.now(),
      status: STATUSES.PASSED,
      ...(overrides?.attributes.length ? { attributes: overrides.attributes } : {}),
      ...(overrides?.description !== undefined ? { description: overrides.description } : {}),
    });
    this.testOverrides.delete(tempId);
  }

  onTestEnd() {
    recorder.add(async () => {
      debug(`closing ${this.currentMetaSteps.length} metasteps for failed test`);
      if (this.failedStep) await this.finishStep(this.failedStep);
      await Promise.all(this.currentMetaSteps.reverse().map((m) => this.finishStep(m)));
      this.stepObj = null;
      this.testObj = null;
    });
  }

  onSuiteEnd(suite: RpSuite) {
    recorder.add(async () => {
      debug(`${suite.tempId}: Suite '${suite.title}' finished.`);
      const overrides = this.suiteOverrides.get(suite.title);
      // No status: ReportPortal derives it from the children.
      const response = this.rpClient.finishTestItem(suite.tempId as string, {
        endTime: suite.endTime || this.rpClient.helpers.now(),
        ...(overrides?.attributes.length ? { attributes: overrides.attributes } : {}),
        ...(overrides?.description !== undefined ? { description: overrides.description } : {}),
      });
      this.suiteOverrides.delete(suite.title);
      return response;
    });
  }

  async onEnd() {
    debug('Finishing launch...');
    try {
      if (!this.config.launchId) await this.finishLaunch();
    } finally {
      this.unregisterRpListeners();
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

  private async startMetaSteps(
    step: RpStep,
  ): Promise<RpStep | ClientResponse<StartTestItemResponse>> {
    let metaStepObj: any = {};
    const metaSteps = metaStepsToArray(step.metaStep as RpStep | null | undefined);

    for (let j = this.currentMetaSteps.length - 1; j >= metaSteps.length; j--) {
      await this.finishStep(this.currentMetaSteps[j]);
    }

    for (const i in metaSteps) {
      const metaStep = metaSteps[i];
      if (isEqualMetaStep(metaStep, this.currentMetaSteps[i])) {
        metaStep.tempId = this.currentMetaSteps[i].tempId;
        continue;
      }
      for (let j = this.currentMetaSteps.length - 1; j >= Number(i); j--) {
        await this.finishStep(this.currentMetaSteps[j]);
        delete this.currentMetaSteps[j];
      }

      metaStepObj = this.currentMetaSteps[Number(i) - 1] || metaStepObj;

      const isNested = !!metaStepObj.tempId;
      metaStepObj = this.startTestItem(
        metaStep.toString(),
        TEST_ITEM_TYPES.STEP,
        metaStepObj.tempId || (this.testObj && this.testObj.tempId),
        false,
      );
      metaStep.tempId = metaStepObj?.tempId;
      debug(
        `${metaStep.tempId}: The stepId '${metaStep.toString()}' is started. Nested: ${isNested}`,
      );
    }

    this.currentMetaSteps = deepClone(metaSteps);
    return (
      this.currentMetaSteps[this.currentMetaSteps.length - 1] ||
      (this.testObj as ClientResponse<StartTestItemResponse>)
    );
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
}

function plugin(config: PluginConfig): ReportPortalPlugin {
  return new ReportPortalPlugin(config);
}

// Allow `const { ReportingApi } = require('@reportportal/agent-js-codecept')`
// while `require(...)` still returns the factory.
// eslint-disable-next-line @typescript-eslint/no-namespace
namespace plugin {
  // eslint-disable-next-line import/prefer-default-export, @typescript-eslint/no-shadow
  export const ReportingApi = ReportingApiImpl;
}

export = plugin;
