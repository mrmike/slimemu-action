import * as core from '@actions/core';
import {
  acquireLeases,
  LeaseInfo,
  releaseLeases,
  stopDaemon,
  uploadArchivedLogs,
} from './shared/daemon.js';
import { runScriptsForLeases } from './shared/exec.js';
import { getRunInputs } from './shared/inputs.js';
import { prepareEnvironment } from './shared/prepare.js';

async function main(): Promise<void> {
  const inputs = getRunInputs();
  let leases: LeaseInfo[] = [];
  let cacheDir = '';
  let exitCode = 1;

  try {
    const prep = await prepareEnvironment(inputs, {
      needDaemon: true,
      instances: inputs.instances,
      useSnapshot: inputs.useSnapshot,
      saveSnapshotOnMiss: inputs.useSnapshot,
    });
    cacheDir = prep.cacheDir;

    leases = await acquireLeases(inputs, inputs.instances, inputs.useSnapshot);
    const serials = leases.map((l) => l.adb_serial).join(',');
    const allRestored = leases.every((l) => l.restored_from_snapshot);

    core.setOutput('version', prep.resolvedVersion);
    core.setOutput('adb-serial', leases[0].adb_serial);
    core.setOutput('adb-serials', serials);
    core.setOutput('leases-json', JSON.stringify(leases));
    core.setOutput('restored-from-snapshot', String(allRestored));
    core.setOutput('image-cache-hit', String(prep.imageCacheHit));
    core.setOutput('snapshot-cache-hit', String(prep.snapshotCacheHit));

    const runRes = await runScriptsForLeases(
      leases,
      inputs.script,
      inputs.workingDirectory,
      inputs.shardMode,
    );
    exitCode = runRes.exitCode;
    core.setOutput('exit-code', String(exitCode));

    if (exitCode !== 0) {
      core.setFailed(`Script exited with code ${exitCode}`);
    }
  } catch (err) {
    exitCode = 1;
    core.setOutput('exit-code', '1');
    core.setFailed(err instanceof Error ? err.message : String(err));
  } finally {
    if (leases.length > 0) {
      await releaseLeases(leases.map((l) => l.lease_id));
    }
    await stopDaemon();

    const shouldUpload =
      inputs.uploadLogs === 'always' ||
      (inputs.uploadLogs === 'on-failure' && exitCode !== 0);
    if (shouldUpload && cacheDir) {
      await uploadArchivedLogs(inputs.logsArtifactName, cacheDir);
    }
  }
}

void main();
