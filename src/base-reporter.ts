const { event } = codeceptjs;

const EVENT_MAP = {
  onWorkersBegin: event.workers.before,
  onWorkersEnd: event.workers.result,
  onBegin: event.all.before,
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
};

export abstract class BaseReporter {
  constructor() {
    for (const [method, name] of Object.entries(EVENT_MAP)) {
      const listener = (this as Record<string, unknown>)[method];
      // Older CodeceptJS lacks some events, e.g. workers.result (added in 3.6.0).
      if (name && typeof listener === 'function') event.dispatcher.on(name, listener.bind(this));
    }
  }
}
