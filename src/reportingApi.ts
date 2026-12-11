import PublicReportingAPI = require('@reportportal/client-javascript/publicReportingAPI');
import type { Attribute } from '@reportportal/client-javascript/models';

export const ReportingApi = {
  addAttributes: (attributes: Attribute[], suite?: string): void =>
    PublicReportingAPI.addAttributes(attributes, suite),
  setDescription: (text: string, suite?: string): void =>
    PublicReportingAPI.setDescription(text, suite),
};

export type ReportingApiType = typeof ReportingApi;
