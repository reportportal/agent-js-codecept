import codeceptjsModule = require('codeceptjs');

const { event } = codeceptjsModule;

type Listener = (...args: unknown[]) => unknown;

const EVENT_MAP = {
  onWorkersBegin: event.workers.before,
  onWorkersEnd: event.workers.result,
  onBegin: event.all.before,
  onAllAfter: event.all.after,
  onEnd: event.all.result,
  onSuiteBegin: event.suite.before,
  onSuiteEnd: event.suite.after,
  onTestBegin: event.test.before,
  onTestPassed: event.test.passed,
  onTestFailed: event.test.failed,
  onTestSkipped: event.test.skipped,
  onTestEnd: event.test.after,
  onStepBegin: event.step.before,
  onStepPassed: event.step.passed,
  onStepFailed: event.step.failed,
  onStepEnd: event.step.after,
  onHookFailed: event.hook.failed,
};

export abstract class BaseReporter {
  // CodeceptJS 4 repeats worker events here
  protected mainWorkersMode = false;

  constructor() {
    for (const [method, name] of Object.entries(EVENT_MAP)) {
      event.dispatcher.on(name, (...args: unknown[]) => {
        if (this.mainWorkersMode && method !== 'onWorkersEnd') return undefined;
        return (this as unknown as Record<string, Listener>)[method]?.(...args);
      });
    }
  }
}
