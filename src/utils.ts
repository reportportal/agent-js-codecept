import * as path from 'path';
import { STATUSES } from '@reportportal/client-javascript/constants';
import type { AgentParams, Attribute } from '@reportportal/client-javascript/models';
import type { RpStep, RpSuite, RpTest, CodeceptError, MetaStepSnapshot } from './models';

// eslint-disable-next-line global-require
const pjson = require('@reportportal/agent-js-codecept/package.json') as {
  name: string;
  version: string;
};

function getFrameworkVersion(): string {
  try {
    // eslint-disable-next-line global-require
    return require('codeceptjs').codecept.version() || 'not_set';
  } catch {
    return 'not_set';
  }
}

export function getAgentInfo(): Required<AgentParams> {
  return {
    version: pjson.version,
    name: pjson.name,
    framework_version: getFrameworkVersion(),
  };
}

export function getSystemAttribute(): Attribute {
  return {
    key: 'agent',
    value: `${pjson.name}|${pjson.version}`,
    system: true,
  };
}

// Internal CodeceptJS 4 messages
const RECORDER_LOG =
  /^\[\d+\] .*(recording promises|Retrying\.\.\.|Error \||Error \(Non-Terminated\) \|)/;

export function isRecorderLog(message: unknown): boolean {
  return typeof message === 'string' && RECORDER_LOG.test(message);
}

function codeceptDir(): string | undefined {
  const value = (global as { codecept_dir?: unknown }).codecept_dir;
  return typeof value === 'string' && value ? value : undefined;
}

export function getCodeRef(file: string | undefined, titles: string[]): string | undefined {
  const parts = titles.filter((title) => typeof title === 'string' && title.length > 0);
  if (!file) return parts.length ? parts.join('/') : undefined;
  const base = codeceptDir();
  const relative = base ? path.relative(base, file) : file;
  const posix = relative.split(path.sep).join('/');
  return [posix, ...parts].join('/');
}

export function suiteCodeRef(suite: RpSuite): string | undefined {
  return getCodeRef(suite.file, [suite.title]);
}

export function testCodeRef(test: RpTest): string | undefined {
  const { parent } = test;
  const file = test.file || parent?.file;
  const titles = parent ? [parent.title, test.title] : [test.title];
  return getCodeRef(file, titles);
}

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

// Retry events carry the first attempt
export function runningAttempt(test: RpTest): RpTest {
  const running = test.ctx?.test;
  if (
    running &&
    running !== test &&
    (running._currentRetry || 0) > 0 &&
    running.title === test.title &&
    running.parent === test.parent
  ) {
    return running;
  }
  return test;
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
