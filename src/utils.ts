import { STATUSES } from '@reportportal/client-javascript/constants';
import type {
  RpStep,
  RpTest,
  RpSuite,
  CodeceptError,
  WorkersResult,
  MetaStepSnapshot,
} from './models';

export function iterateMetaSteps(
  step: RpStep | null | undefined,
  fn: (metaStep: RpStep) => void,
): void {
  if (step && step.metaStep) iterateMetaSteps(step.metaStep, fn);
  if (step) fn(step);
}

export function metaStepsToArray(step: RpStep | null | undefined): RpStep[] {
  const metaSteps: RpStep[] = [];
  iterateMetaSteps(step, (metaStep) => metaSteps.push(metaStep));
  return metaSteps;
}

export function snapshotMetaSteps(step: RpStep | null | undefined): MetaStepSnapshot[] {
  return metaStepsToArray(step).map((metaStep) => ({
    ref: metaStep,
    key: [metaStep.actor, metaStep.name, (metaStep.args || []).join(',')].join('|'),
    title: metaStep.toString(),
  }));
}

export function errorMessage(err: CodeceptError): string {
  return err.stack ?? err.cliMessage?.() ?? String(err);
}

export function workersFailed(result: WorkersResult): boolean {
  if (typeof result.hasFailed === 'boolean') return result.hasFailed;
  const { tests } = result;
  if (!tests || Array.isArray(tests)) return false;
  // CodeceptJS 3.6 also lists as failed the failed attempts of tests passed on retry and
  // runtime-skipped tests; the suite entries of hook failures have no uid.
  const notFailed = new Set(
    [...(tests.passed ?? []), ...(tests.skipped ?? [])].map((entry) => entry.uid).filter(Boolean),
  );
  return (tests.failed ?? []).some((entry) => !entry.uid || !notFailed.has(entry.uid));
}

// test.passed / test.failed carry the first attempt; ctx.test is the running retry clone.
// ctx is shared by the suite: on CodeceptJS 3.7 hook failures it is another test.
export function runningAttempt(test: RpTest): RpTest {
  const running = test.ctx?.test;
  if (
    running &&
    running.retriedTitle &&
    (running._currentRetry || 0) > 0 &&
    running.title === test.title &&
    running.parent === test.parent
  ) {
    return running;
  }
  return test;
}

// 3.6 passes the Mocha suite to test.failed / test.after on hook failures.
export function isSuite(value: unknown): value is RpSuite {
  const { tests, suites } = (value || {}) as Partial<RpSuite>;
  return Array.isArray(tests) && Array.isArray(suites);
}

export function skipReason(test: RpTest): string | undefined {
  const message = test.opts?.skipInfo?.message;
  return typeof message === 'string' && message ? message : undefined;
}

export function rpStatus(status: string | undefined): STATUSES | undefined {
  if (status === 'success') return STATUSES.PASSED;
  if (status === 'failed') return STATUSES.FAILED;
  return status as STATUSES | undefined;
}
