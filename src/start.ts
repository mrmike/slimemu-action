import * as core from '@actions/core';
import { acquireLeases } from './shared/daemon.js';
import { getStartInputs } from './shared/inputs.js';
import { prepareEnvironment } from './shared/prepare.js';

async function main(): Promise<void> {
  const inputs = getStartInputs();

  try {
    const prep = await prepareEnvironment(inputs, {
      needDaemon: true,
      instances: inputs.instances,
      useSnapshot: inputs.useSnapshot,
      saveSnapshotOnMiss: inputs.useSnapshot,
    });

    const leases = await acquireLeases(inputs, inputs.instances, inputs.useSnapshot);
    const serials = leases.map((l) => l.adb_serial).join(',');
    const leasesJson = JSON.stringify(leases);
    const allRestored = leases.every((l) => l.restored_from_snapshot);

    // Export environment variables for all subsequent workflow steps.
    core.exportVariable('ANDROID_SERIAL', leases[0].adb_serial);
    core.exportVariable('SLIM_EMU_LEASE_ID', leases[0].lease_id);
    core.exportVariable('SLIM_EMU_AGENT_SOCKET', leases[0].agent_socket);
    core.exportVariable('SLIM_EMU_SERIALS', serials);
    core.exportVariable('SLIM_EMU_LEASES_JSON', leasesJson);

    // Persist state for start-post.ts guaranteed teardown & log upload.
    core.saveState('lease-ids', JSON.stringify(leases.map((l) => l.lease_id)));
    core.saveState('cache-dir', prep.cacheDir);
    core.saveState('upload-logs', inputs.uploadLogs);
    core.saveState('logs-artifact-name', inputs.logsArtifactName);

    core.setOutput('lease-id', leases[0].lease_id);
    core.setOutput('adb-serial', leases[0].adb_serial);
    core.setOutput('agent-socket', leases[0].agent_socket);
    core.setOutput('adb-serials', serials);
    core.setOutput('leases-json', leasesJson);
    core.setOutput('restored-from-snapshot', String(allRestored));
    core.setOutput('image-cache-hit', String(prep.imageCacheHit));
    core.setOutput('snapshot-cache-hit', String(prep.snapshotCacheHit));
  } catch (err) {
    core.setFailed(err instanceof Error ? err.message : String(err));
  }
}

void main();
