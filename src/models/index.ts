/// <reference types="codeceptjs" />
import type { STATUSES } from '@reportportal/client-javascript/constants';
import type { Attribute, ReportPortalConfig } from '@reportportal/client-javascript/models';

export interface AddAttributesPayload {
  attributes: Attribute[];
  suite?: string;
}

export interface SetDescriptionPayload {
  text: string;
  suite?: string;
}

export interface ItemMetadata {
  attributes: Attribute[];
  description?: string;
}

// print is untyped upstream.
export type CodeceptOutput = typeof CodeceptJS.output & {
  print: (...messages: unknown[]) => void;
};

export interface ScreenshotHelper {
  saveScreenshot(fileName: string): Promise<void>;
}

// Omit to retype ctx.
export interface RpTest extends Omit<CodeceptJS.Test, 'ctx'> {
  tempId?: string;
  retriedTitle?: string;
  endTime?: number;
  startTime?: number;
  _retries?: number;
  _currentRetry?: number;
  ctx?: { test?: RpTest };
  // Mocha fields missing from the CodeceptJS typings.
  parent?: RpSuite;
  pending?: boolean;
}

export interface RpSuite extends CodeceptJS.Suite {
  tempId?: string;
  endTime?: number;
  tests: RpTest[];
  suites: RpSuite[];
}

export interface RpStep extends CodeceptJS.Step {
  tempId?: string;
  startTime?: number;
  endTime?: number;
}

// A MetaStep level as seen at step.before.
export interface MetaStepSnapshot {
  ref: RpStep;
  // actor|name|raw args: compared only, never reported (args may hold secrets).
  key: string;
  title: string;
}

export interface OpenMetaStep extends MetaStepSnapshot {
  tempId?: string;
  status?: STATUSES;
}

export interface HookFailure {
  err: CodeceptError;
  // Logged on a test item.
  reported: boolean;
}

export interface SuiteState {
  // Distinct errors, in arrival order.
  hookFailures: HookFailure[];
  anyStarted: boolean;
  // Started from test.skipped (Feature.skip): no suite.before / suite.after.
  lazy: boolean;
  finished: boolean;
}

// A simplified test; hook failures add the suite, which has no uid.
export interface WorkersTestEntry {
  uid?: string;
  title?: string;
}

// workers.result payload: a Result on CodeceptJS 3.7, `{ suites, tests: { passed, failed, skipped } }` on 3.6.
export interface WorkersResult {
  hasFailed?: boolean;
  tests?:
    | CodeceptJS.Test[]
    | { passed?: WorkersTestEntry[]; failed?: WorkersTestEntry[]; skipped?: WorkersTestEntry[] };
}

// Assertion errors lack stack.
export interface CodeceptError extends Error {
  cliMessage?: () => string;
}

type ClientOptions = Pick<
  ReportPortalConfig,
  | 'apiKey'
  | 'endpoint'
  | 'project'
  | 'launch'
  | 'description'
  | 'attributes'
  | 'mode'
  | 'debug'
  | 'restClientConfig'
  | 'skippedIsNotIssue'
>;

// Required keys may come from env.
export interface PluginConfig extends Partial<ClientOptions> {
  launchId?: string;
  rerun?: boolean;
  rerunOf?: string;
}

export type FullConfig = PluginConfig &
  Required<
    Pick<
      PluginConfig,
      'launch' | 'description' | 'attributes' | 'mode' | 'debug' | 'skippedIsNotIssue'
    >
  >;
