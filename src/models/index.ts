/// <reference types="codeceptjs" />
import type { STATUSES, TEST_ITEM_TYPES } from '@reportportal/client-javascript/constants';
import type {
  Attribute,
  LogOptions,
  ReportPortalConfig,
} from '@reportportal/client-javascript/models';

export interface AddAttributesPayload {
  attributes: Attribute[];
  suite?: string;
}

export interface SetDescriptionPayload {
  text: string;
  suite?: string;
}

export interface SetTestCaseIdPayload {
  testCaseId: string;
  suite?: string;
}

export interface SetStatusPayload {
  status: STATUSES;
  suite?: string;
}

export interface AddLogPayload {
  log: LogOptions;
  suite?: string;
}

export interface ItemMetadata {
  attributes?: Attribute[];
  description?: string;
  testCaseId?: string;
  status?: STATUSES;
}

export interface StartItemParams {
  title: string;
  type: TEST_ITEM_TYPES;
  parentId?: string | null;
  hasStats?: boolean;
  retry?: boolean;
  codeRef?: string;
}

export interface ReportFailureParams {
  attempt: RpTest;
  err: CodeceptError;
  failedStep?: RpStep | null;
}

export interface ReportSkippedParams {
  test: RpTest;
  suiteTempId: string;
  description?: string;
}

export type CodeceptOutput = typeof CodeceptJS.output & {
  print: (...messages: unknown[]) => void;
};

export interface ScreenshotHelper {
  saveScreenshot(fileName: string): Promise<void>;
}

export interface RpContext {
  test?: RpTest;
}

export interface RpTest {
  title: string;
  tempId?: string;
  endTime?: number;
  file?: string;
  parent?: RpSuite;
  pending?: boolean;
  ctx?: RpContext;
  opts?: { skipInfo?: { message?: string } };
  _retries?: number;
  _currentRetry?: number;
}

export interface RpSuite {
  title: string;
  tempId?: string;
  endTime?: number;
  file?: string;
  tests: RpTest[];
}

export interface RpHook {
  hookName?: string;
  err?: CodeceptError;
  ctx?: RpContext;
}

export interface RpStep extends CodeceptJS.Step {
  tempId?: string;
  startTime?: number;
  endTime?: number;
}

export interface MetaStepSnapshot {
  ref: RpStep;
  key: string;
  title: string;
}

export interface OpenMetaStep extends MetaStepSnapshot {
  tempId?: string;
  status?: STATUSES;
}

export interface HookFailure {
  err: CodeceptError;
  // CodeceptJS changes err.stack later
  message: string;
  reported: boolean;
}

export interface SuiteState {
  hookFailures: HookFailure[];
  anyStarted: boolean;
  lazy: boolean;
  finished: boolean;
}

export type WorkersResult = Pick<CodeceptJS.Result, 'hasFailed'>;

export interface CodeceptError extends Error {
  cliMessage?: () => string;
}

export interface PluginConfig extends Partial<ReportPortalConfig> {
  launchId?: string;
  rerun?: boolean;
  rerunOf?: string;
}
