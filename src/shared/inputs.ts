import * as core from '@actions/core';

export type ShardMode = 'parallel' | 'shared';
export type UploadLogsMode = 'always' | 'on-failure' | 'never';

export interface SetupInputs {
  version: string;
  image: string;
  arch: string;
  imageSource: string;
  registry: string;
  imageSha256: string;
  publicKey: string;
  insecureSkipVerify: boolean;
  cacheImage: boolean;
  prewarm: boolean;
  cacheSnapshot: boolean;
  cacheKeyPrefix: string;
  ram?: number;
  cpus: number;
  display: string;
  offline: boolean;
  enableKvm: boolean;
  installDeps: boolean;
  token: string;
}

export interface RunInputs extends SetupInputs {
  script: string;
  workingDirectory: string;
  instances: number;
  shardMode: ShardMode;
  useSnapshot: boolean;
  bootTimeout: number;
  uploadLogs: UploadLogsMode;
  logsArtifactName: string;
}

export interface StartInputs extends SetupInputs {
  instances: number;
  useSnapshot: boolean;
  uploadLogs: UploadLogsMode;
  logsArtifactName: string;
}

export function parseBool(raw: string, defaultValue: boolean): boolean {
  const v = raw.trim().toLowerCase();
  if (!v) return defaultValue;
  if (v === 'true' || v === '1' || v === 'yes') return true;
  if (v === 'false' || v === '0' || v === 'no') return false;
  throw new Error(`Invalid boolean input value: "${raw}"`);
}

export function parsePositiveInt(
  raw: string,
  name: string,
  defaultValue?: number,
): number | undefined {
  const v = raw.trim();
  if (!v) return defaultValue;
  const parsed = Number.parseInt(v, 10);
  if (!Number.isFinite(parsed) || parsed <= 0 || String(parsed) !== v) {
    throw new Error(`Input "${name}" must be a positive integer (got "${raw}")`);
  }
  return parsed;
}

export function parseShardMode(raw: string): ShardMode {
  const v = (raw.trim() || 'parallel').toLowerCase();
  if (v === 'parallel' || v === 'shared') return v;
  throw new Error(`Input "shard-mode" must be "parallel" or "shared" (got "${raw}")`);
}

export function parseUploadLogsMode(raw: string): UploadLogsMode {
  const v = (raw.trim() || 'on-failure').toLowerCase();
  if (v === 'always' || v === 'on-failure' || v === 'never') return v;
  throw new Error(
    `Input "upload-logs" must be "always", "on-failure", or "never" (got "${raw}")`,
  );
}

function readCommonSetupInputs(defaultImage: string): SetupInputs {
  return {
    version: core.getInput('version') || 'latest',
    image: core.getInput('image') || defaultImage,
    arch: core.getInput('arch').trim(),
    imageSource: core.getInput('image-source').trim() || 'r2',
    registry: core.getInput('registry').trim(),
    imageSha256: core.getInput('image-sha256').trim(),
    publicKey: core.getInput('public-key').trim(),
    insecureSkipVerify: parseBool(core.getInput('insecure-skip-verify'), false),
    cacheImage: parseBool(core.getInput('cache-image'), true),
    prewarm: parseBool(core.getInput('prewarm'), false),
    cacheSnapshot: parseBool(core.getInput('cache-snapshot'), true),
    cacheKeyPrefix: core.getInput('cache-key-prefix').trim() || 'slim-emu',
    ram: parsePositiveInt(core.getInput('ram'), 'ram'),
    cpus: parsePositiveInt(core.getInput('cpus'), 'cpus', 2) ?? 2,
    display: core.getInput('display').trim(),
    offline: parseBool(core.getInput('offline'), true),
    enableKvm: parseBool(core.getInput('enable-kvm'), true),
    installDeps: parseBool(core.getInput('install-deps'), true),
    token: core.getInput('token') || process.env.GITHUB_TOKEN || '',
  };
}

export function getSetupInputs(): SetupInputs {
  return readCommonSetupInputs('');
}

export function getRunInputs(): RunInputs {
  const base = readCommonSetupInputs('android-36');
  const script = core.getInput('script', { required: true });
  const jobName = process.env.GITHUB_JOB || 'job';
  return {
    ...base,
    script,
    workingDirectory: core.getInput('working-directory').trim() || '.',
    instances: parsePositiveInt(core.getInput('instances'), 'instances', 1) ?? 1,
    shardMode: parseShardMode(core.getInput('shard-mode')),
    useSnapshot: parseBool(core.getInput('use-snapshot'), true),
    bootTimeout: parsePositiveInt(core.getInput('boot-timeout'), 'boot-timeout', 60) ?? 60,
    uploadLogs: parseUploadLogsMode(core.getInput('upload-logs')),
    logsArtifactName:
      core.getInput('logs-artifact-name').trim() || `slim-emu-logs-${jobName}`,
  };
}

export function getStartInputs(): StartInputs {
  const base = readCommonSetupInputs('android-36');
  const jobName = process.env.GITHUB_JOB || 'job';
  return {
    ...base,
    instances: parsePositiveInt(core.getInput('instances'), 'instances', 1) ?? 1,
    useSnapshot: parseBool(core.getInput('use-snapshot'), true),
    uploadLogs: parseUploadLogsMode(core.getInput('upload-logs')),
    logsArtifactName:
      core.getInput('logs-artifact-name').trim() || `slim-emu-logs-${jobName}`,
  };
}
