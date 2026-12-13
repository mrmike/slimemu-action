import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { DefaultArtifactClient } from '@actions/artifact';
import * as core from '@actions/core';
import * as exec from '@actions/exec';
import { SetupInputs } from './inputs.js';

export interface LeaseInfo {
  lease_id: string;
  adb_serial: string;
  agent_socket: string;
  stream_socket?: string;
  ram_mb: number;
  backend: string;
  restored_from_snapshot: boolean;
}

export interface DoctorReport {
  os: string;
  arch: string;
  default_backend: string;
  kvm_available: boolean;
  vhost_vsock_available?: boolean;
  crosvm_path?: string;
  vz_helper_path?: string;
  adb_path?: string;
  cache_dir: string;
  runtime_dir: string;
  logs_dir: string;
}

export async function runDoctor(): Promise<DoctorReport | undefined> {
  let out = '';
  const code = await exec.exec('slim-emu', ['doctor', '--json'], {
    ignoreReturnCode: true,
    silent: true,
    listeners: {
      stdout: (d) => {
        out += d.toString();
      },
    },
  });
  if (code !== 0 || !out.trim()) return undefined;
  try {
    return JSON.parse(out) as DoctorReport;
  } catch {
    return undefined;
  }
}

export async function startDaemon(instances: number, ramPerVmMb?: number): Promise<void> {
  // Check if slim-emud is already running.
  const statusCode = await exec.exec('slim-emu', ['daemon', 'status', '--json'], {
    ignoreReturnCode: true,
    silent: true,
  });
  if (statusCode === 0) {
    core.info('slim-emud is already running.');
    return;
  }

  const effectiveRam = ramPerVmMb ?? 1024;
  const maxInstances = Math.max(instances, 2);
  const hostRamMb = Math.floor(os.totalmem() / (1024 * 1024));
  const requestedTotalRam = effectiveRam * maxInstances + 512;
  const maxTotalRamMb = Math.max(
    Math.min(requestedTotalRam, Math.floor(hostRamMb * 0.85)),
    effectiveRam * maxInstances,
  );

  const logFile = path.join(os.tmpdir(), 'slim-emud-action.log');
  const outFd = fs.openSync(logFile, 'a');

  core.info(
    `Starting slim-emud (max-instances=${maxInstances}, max-total-ram-mb=${maxTotalRamMb})...`,
  );
  const child = spawn(
    'slim-emu',
    [
      'daemon',
      'start',
      '--max-instances',
      String(maxInstances),
      '--max-total-ram-mb',
      String(maxTotalRamMb),
    ],
    {
      detached: true,
      stdio: ['ignore', outFd, outFd],
    },
  );
  child.unref();
  fs.closeSync(outFd);

  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const rc = await exec.exec('slim-emu', ['daemon', 'status', '--json'], {
      ignoreReturnCode: true,
      silent: true,
    });
    if (rc === 0) {
      core.info('slim-emud is ready.');
      return;
    }
    await new Promise((r) => setTimeout(r, 200));
  }

  const tail = fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8').slice(-2000) : '';
  throw new Error(`Timed out waiting for slim-emud to start.\n${tail}`);
}

export async function stopDaemon(): Promise<void> {
  await exec.exec('slim-emu', ['daemon', 'stop'], {
    ignoreReturnCode: true,
    silent: true,
  });
}

export async function prewarmSnapshot(inputs: SetupInputs): Promise<void> {
  const args = ['snapshot', 'prewarm', '--image', inputs.image];
  if (inputs.ram) args.push('--ram', String(inputs.ram));
  if (inputs.cpus) args.push('--cpus', String(inputs.cpus));
  if (inputs.display) args.push('--display', inputs.display);
  if (inputs.offline) args.push('--offline');

  core.info(`Prewarming golden snapshot for "${inputs.image}"...`);
  await exec.exec('slim-emu', args);
}

export async function acquireLease(
  inputs: SetupInputs,
  useSnapshot: boolean,
): Promise<LeaseInfo> {
  const args = ['acquire', '--image', inputs.image, '--json'];
  if (inputs.ram) args.push('--ram', String(inputs.ram));
  if (inputs.cpus) args.push('--cpus', String(inputs.cpus));
  if (inputs.display) args.push('--display', inputs.display);
  if (inputs.offline) args.push('--offline');
  if (!useSnapshot) args.push('--no-snapshot');

  let stdout = '';
  await exec.exec('slim-emu', args, {
    listeners: {
      stdout: (data) => {
        stdout += data.toString();
      },
    },
    silent: true,
  });

  const lease = JSON.parse(stdout) as LeaseInfo;
  core.info(
    `Acquired ${lease.lease_id} (adb=${lease.adb_serial}, snapshot=${lease.restored_from_snapshot})`,
  );
  return lease;
}

export async function acquireLeases(
  inputs: SetupInputs,
  instances: number,
  useSnapshot: boolean,
): Promise<LeaseInfo[]> {
  core.info(`Acquiring ${instances} emulator lease(s) in parallel...`);
  const tasks = Array.from({ length: instances }, () => acquireLease(inputs, useSnapshot));
  return Promise.all(tasks);
}

export async function releaseLeases(leaseIds: string[]): Promise<void> {
  await Promise.all(
    leaseIds.map((id) =>
      exec.exec('slim-emu', ['release', id], {
        ignoreReturnCode: true,
        silent: true,
      }),
    ),
  );
}

function listFilesRecursive(dir: string): string[] {
  const results: string[] = [];
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...listFilesRecursive(full));
    } else if (entry.isFile()) {
      results.push(full);
    }
  }
  return results;
}

export async function uploadArchivedLogs(
  artifactName: string,
  cacheDir: string,
): Promise<void> {
  const logsDir = path.join(cacheDir, 'logs');
  const files = listFilesRecursive(logsDir);
  if (files.length === 0) {
    core.info(`No archived SlimEmu logs found in ${logsDir}.`);
    return;
  }

  try {
    const client = new DefaultArtifactClient();
    const res = await client.uploadArtifact(artifactName, files, logsDir);
    core.info(
      `Uploaded ${files.length} SlimEmu log file(s) as artifact "${artifactName}" (id=${res.id ?? 'unknown'}).`,
    );
  } catch (err) {
    core.warning(`Failed to upload SlimEmu logs artifact: ${String(err)}`);
  }
}
