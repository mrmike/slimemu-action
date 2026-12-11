import * as core from '@actions/core';
import { stopDaemon } from './shared/daemon.js';
import { getSetupInputs } from './shared/inputs.js';
import { prepareEnvironment } from './shared/prepare.js';

async function main(): Promise<void> {
  const inputs = getSetupInputs();
  const shouldPrewarm = inputs.prewarm && Boolean(inputs.image);

  try {
    const res = await prepareEnvironment(inputs, {
      needDaemon: shouldPrewarm,
      instances: 1,
      useSnapshot: shouldPrewarm,
      saveSnapshotOnMiss: shouldPrewarm,
    });

    if (shouldPrewarm) {
      await stopDaemon();
    }

    core.setOutput('version', res.resolvedVersion);
    core.setOutput('cache-dir', res.cacheDir);
    core.setOutput('backend', res.backend);
    core.setOutput('image-cache-hit', String(res.imageCacheHit));
    core.setOutput('snapshot-cache-hit', String(res.snapshotCacheHit));
  } catch (err) {
    core.setFailed(err instanceof Error ? err.message : String(err));
  }
}

void main();
