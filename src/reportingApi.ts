import PublicReportingAPI = require('@reportportal/client-javascript/publicReportingAPI');
import { PREDEFINED_LOG_LEVELS } from '@reportportal/client-javascript/constants';
import type { STATUSES, LOG_LEVELS } from '@reportportal/client-javascript/constants';
import type { Attachment, Attribute } from '@reportportal/client-javascript/models';

// The plugin ignores the value: any non-empty `suite` targets the currently open suite.
const CURRENT_SUITE = 'current-suite';

export const ReportingApi = {
  addAttributes: (attributes: Attribute[]): void => PublicReportingAPI.addAttributes(attributes),
  setDescription: (text: string): void => PublicReportingAPI.setDescription(text),
  setTestCaseId: (testCaseId: string): void => PublicReportingAPI.setTestCaseId(testCaseId),
  setStatus: (status: STATUSES): void => PublicReportingAPI.setStatus(status),
  log: (message: string, level?: LOG_LEVELS, file?: Attachment): void =>
    PublicReportingAPI.addLog({ level: level ?? PREDEFINED_LOG_LEVELS.INFO, message, file }),

  addSuiteAttributes: (attributes: Attribute[]): void =>
    PublicReportingAPI.addAttributes(attributes, CURRENT_SUITE),
  setSuiteDescription: (text: string): void =>
    PublicReportingAPI.setDescription(text, CURRENT_SUITE),
  setSuiteTestCaseId: (testCaseId: string): void =>
    PublicReportingAPI.setTestCaseId(testCaseId, CURRENT_SUITE),
  setSuiteStatus: (status: STATUSES): void => PublicReportingAPI.setStatus(status, CURRENT_SUITE),
  suiteLog: (message: string, level?: LOG_LEVELS, file?: Attachment): void =>
    PublicReportingAPI.addLog(
      { level: level ?? PREDEFINED_LOG_LEVELS.INFO, message, file },
      CURRENT_SUITE,
    ),

  setLaunchStatus: (status: STATUSES): void => PublicReportingAPI.setLaunchStatus(status),
  launchLog: (message: string, level?: LOG_LEVELS, file?: Attachment): void =>
    PublicReportingAPI.addLaunchLog({ level: level ?? PREDEFINED_LOG_LEVELS.INFO, message, file }),
};
