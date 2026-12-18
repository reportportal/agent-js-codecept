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
}

export interface RpSuite extends CodeceptJS.Suite {
  tempId?: string;
  endTime?: number;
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

// workers.result payload: a Result on CodeceptJS 3.7, `{ suites, tests: { passed, failed, skipped } }` on 3.6.
export interface WorkersResult {
  hasFailed?: boolean;
  tests?: CodeceptJS.Test[] | { failed?: unknown[] };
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
>;

// Required keys may come from env.
export interface PluginConfig extends Partial<ClientOptions> {
  launchId?: string;
  rerun?: boolean;
  rerunOf?: string;
}

export type FullConfig = PluginConfig &
  Required<Pick<PluginConfig, 'launch' | 'description' | 'attributes' | 'mode' | 'debug'>>;
