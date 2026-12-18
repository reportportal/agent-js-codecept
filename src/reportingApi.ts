import PublicReportingAPI = require('@reportportal/client-javascript/publicReportingAPI');
import type { Attribute } from '@reportportal/client-javascript/models';

// The plugin ignores the value: any non-empty `suite` targets the currently open suite.
const CURRENT_SUITE = 'current-suite';

export const ReportingApi = {
  addAttributes: (attributes: Attribute[]): void => PublicReportingAPI.addAttributes(attributes),
  setDescription: (text: string): void => PublicReportingAPI.setDescription(text),
  addSuiteAttributes: (attributes: Attribute[]): void =>
    PublicReportingAPI.addAttributes(attributes, CURRENT_SUITE),
  setSuiteDescription: (text: string): void =>
    PublicReportingAPI.setDescription(text, CURRENT_SUITE),
};
