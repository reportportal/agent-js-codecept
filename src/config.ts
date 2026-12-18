import { LAUNCH_MODES } from '@reportportal/client-javascript/constants';
import type { PluginConfig, FullConfig } from './models';

const ENV_FALLBACKS = {
  apiKey: 'RP_API_KEY',
  endpoint: 'RP_ENDPOINT',
  project: 'RP_PROJECT',
  launch: 'RP_LAUNCH',
  launchId: 'RP_LAUNCH_ID',
} as const;

export const requiredFields: Array<keyof FullConfig> = ['apiKey', 'endpoint', 'project'];

const isSet = (value: unknown): boolean => value !== undefined && value !== '';

function pick(explicit: string | undefined, envVar: string): string | undefined {
  if (isSet(explicit)) return explicit;
  if (isSet(process.env[envVar])) return process.env[envVar];
  return undefined;
}

// Workers inherit env.
export function shareLaunchId(launchId: string | undefined): void {
  // process.env stores undefined as the string "undefined".
  if (launchId) process.env[ENV_FALLBACKS.launchId] = launchId;
}

export function resolveConfig(config: PluginConfig = {}): FullConfig {
  return {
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
    rerun: config.rerun,
    rerunOf: config.rerunOf,
    restClientConfig: config.restClientConfig,
  };
}
