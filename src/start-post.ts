import * as core from '@actions/core';
import { releaseLeases, stopDaemon, uploadArchivedLogs } from './shared/daemon.js';

async function main(): Promise<void> {
  const rawIds = core.getState('lease-ids');
  const cacheDir = core.getState('cache-dir');
  const uploadLogs = core.getState('upload-logs') || 'on-failure';
  const artifactName = core.getState('logs-artifact-name') || 'slim-emu-logs';

  let leaseIds: string[] = [];
  if (rawIds) {
    try {
      leaseIds = JSON.parse(rawIds) as string[];
    } catch {
      leaseIds = [];
    }
  }

  if (leaseIds.length > 0) {
    core.info(`Releasing ${leaseIds.length} SlimEmu lease(s): ${leaseIds.join(', ')}`);
    await releaseLeases(leaseIds);
  }

  await stopDaemon();

  // In post:, GitHub Actions does not expose overall job status directly in env without expression
  // wiring, so upload when upload-logs is "always" or "on-failure" (best-effort diagnostic archive).
  if (uploadLogs !== 'never' && cacheDir) {
    await uploadArchivedLogs(artifactName, cacheDir);
  }
}

void main();
