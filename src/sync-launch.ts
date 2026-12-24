import { spawnSync } from 'child_process';
import RPClient from '@reportportal/client-javascript';
import type {
  AgentParams,
  ReportPortalConfig,
  StartLaunchOptions,
} from '@reportportal/client-javascript/models';

// CodeceptJS 4 spawns workers synchronously right after `workers.before`, before anything
// queued on the recorder runs. To let workers inherit RP_LAUNCH_ID at spawn, the main process
// must POST /launch synchronously here (CodeceptJS 3 benefits from the same path for free).
export interface SyncLaunchInput {
  clientConfig: ReportPortalConfig;
  launchOptions: StartLaunchOptions;
  agentInfo?: AgentParams;
}

export interface SyncLaunchResult {
  launchId: string;
}

export class SyncLaunchError extends Error {
  readonly stderr: string;

  constructor(message: string, stderr = '') {
    super(message);
    this.name = 'SyncLaunchError';
    this.stderr = stderr;
  }
}

// Exported so unit tests can swap the subprocess entry (default: this compiled file).
export const DEFAULT_SUBPROCESS_ENTRY = __filename;

export function startLaunchSync(
  input: SyncLaunchInput,
  entry: string = DEFAULT_SUBPROCESS_ENTRY,
): SyncLaunchResult {
  const result = spawnSync(process.execPath, [entry], {
    input: JSON.stringify(input),
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  if (result.error) {
    throw new SyncLaunchError(
      `sync launch subprocess did not start: ${result.error.message}`,
      result.stderr || '',
    );
  }
  if (result.status !== 0) {
    throw new SyncLaunchError(
      `sync launch subprocess exited with code ${result.status}`,
      result.stderr || '',
    );
  }

  const launchId = (result.stdout || '').trim();
  if (!launchId) {
    throw new SyncLaunchError('sync launch subprocess returned no launch id', result.stderr || '');
  }
  return { launchId };
}

async function readStdin(): Promise<string> {
  return new Promise((resolve, reject) => {
    let data = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => {
      data += chunk;
    });
    process.stdin.on('end', () => resolve(data));
    process.stdin.on('error', reject);
  });
}

async function runSubprocess(): Promise<void> {
  const raw = await readStdin();
  const { clientConfig, launchOptions, agentInfo }: SyncLaunchInput = JSON.parse(raw);
  const client = new RPClient(clientConfig, agentInfo);
  const launch = client.startLaunch(launchOptions);
  const response = await launch.promise;
  const launchId: string = response?.id;
  if (!launchId) throw new Error('ReportPortal did not return a launch id');
  process.stdout.write(launchId);
}

if (require.main === module) {
  runSubprocess().catch((err: unknown) => {
    const message = err instanceof Error ? err.stack || err.message : String(err);
    process.stderr.write(message);
    process.exit(1);
  });
}
