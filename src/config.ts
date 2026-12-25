import { LAUNCH_MODES } from '@reportportal/client-javascript/constants';
import type { PluginConfig } from './models';

const ENV_FALLBACKS = {
  apiKey: 'RP_API_KEY',
  endpoint: 'RP_ENDPOINT',
  project: 'RP_PROJECT',
  launch: 'RP_LAUNCH',
  launchId: 'RP_LAUNCH_ID',
} as const;

export const requiredFields = ['apiKey', 'endpoint', 'project'] as const;

const isSet = (value: unknown): boolean => value !== undefined && value !== '';

function pick(explicit: string | undefined, envVar: string): string | undefined {
  if (isSet(explicit)) return explicit;
  if (isSet(process.env[envVar])) return process.env[envVar];
  return undefined;
}

export function shareLaunchId(launchId: string | undefined): void {
  if (launchId) process.env[ENV_FALLBACKS.launchId] = launchId;
}

export function resolveConfig(config: PluginConfig = {}) {
  return {
    ...config,
    apiKey: pick(config.apiKey, ENV_FALLBACKS.apiKey),
    endpoint: pick(config.endpoint, ENV_FALLBACKS.endpoint),
    project: pick(config.project, ENV_FALLBACKS.project),
    launch: pick(config.launch, ENV_FALLBACKS.launch) ?? 'codeceptjs tests',
    launchId: pick(config.launchId, ENV_FALLBACKS.launchId),
    description: config.description ?? '',
    attributes: config.attributes ?? [],
    mode: config.mode ?? LAUNCH_MODES.DEFAULT,
    debug: config.debug ?? false,
    skippedIsNotIssue: config.skippedIsNotIssue ?? false,
  };
}

export type FullConfig = ReturnType<typeof resolveConfig>;
