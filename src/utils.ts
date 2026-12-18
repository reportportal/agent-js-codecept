import { STATUSES } from '@reportportal/client-javascript/constants';
import type { RpStep, RpTest, CodeceptError, WorkersResult } from './models';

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

export function isEqualMetaStep(
  metastep1: RpStep | undefined,
  metastep2: RpStep | undefined,
): boolean {
  if (!metastep1 && !metastep2) return true;
  if (!metastep1 || !metastep2) return false;
  return (
    metastep1.actor === metastep2.actor &&
    metastep1.name === metastep2.name &&
    (metastep1.args || []).join(',') === (metastep2.args || []).join(',')
  );
}

export function errorMessage(err: CodeceptError): string {
  return err.stack ?? err.cliMessage?.() ?? String(err);
}

export function workersFailed(result: WorkersResult): boolean {
  if (typeof result.hasFailed === 'boolean') return result.hasFailed;
  const { tests } = result;
  return !Array.isArray(tests) && (tests?.failed?.length ?? 0) > 0;
}

// test.passed / test.failed carry the first attempt; ctx.test is the running retry clone.
export function runningAttemptTempId(test: RpTest): string | undefined {
  if (!test.tempId) return undefined;
  const running = test.ctx?.test;
  if (running && running.retriedTitle && (running._currentRetry || 0) > 0) return running.tempId;
  return test.tempId;
}

export function rpStatus(status: string | undefined): STATUSES | undefined {
  if (status === 'success') return STATUSES.PASSED;
  if (status === 'failed') return STATUSES.FAILED;
  return status as STATUSES | undefined;
}
