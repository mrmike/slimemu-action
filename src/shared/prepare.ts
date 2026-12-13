import * as core from '@actions/core';
import {
  buildSnapshotCacheKey,
  restoreOrPullImage,
  restoreSnapshotCache,
  saveSnapshotCache,
} from './cache.js';
import { prewarmSnapshot, runDoctor, startDaemon } from './daemon.js';
import { SetupInputs } from './inputs.js';
import { installSlimEmu } from './install.js';
import {
  detectPlatform,
  ensureKvmAccess,
  ensureLinuxRuntimeDeps,
  getSlimEmuCacheDir,
  HostPlatform,
} from './platform.js';

export interface PrepareResult {
  platform: HostPlatform;
  cacheDir: string;
  resolvedVersion: string;
  backend: string;
  imageCacheHit: boolean;
  snapshotCacheHit: boolean;
  snapshotCacheKey?: string;
}

export async function prepareEnvironment(
  inputs: SetupInputs,
  options: {
    needDaemon: boolean;
    instances: number;
    useSnapshot: boolean;
    saveSnapshotOnMiss: boolean;
  },
): Promise<PrepareResult> {
  const platform = detectPlatform();
  const cacheDir = getSlimEmuCacheDir();

  if (inputs.enableKvm) {
    await ensureKvmAccess();
  }
  if (inputs.installDeps) {
    await ensureLinuxRuntimeDeps();
  }

  const { resolvedVersion } = await installSlimEmu(inputs.version, platform, inputs.token);

  const doctor = await runDoctor();
  const backend = doctor?.default_backend ?? (platform.os === 'darwin' ? 'vz' : 'crosvm');
  if (doctor) {
    const vsockPart =
      typeof doctor.vhost_vsock_available === 'boolean'
        ? `, vhost_vsock=${doctor.vhost_vsock_available}`
        : '';
    core.info(
      `Host diagnostics: os=${doctor.os}/${doctor.arch}, backend=${doctor.default_backend}, kvm=${doctor.kvm_available}${vsockPart}, crosvm=${doctor.crosvm_path ?? 'missing'}, adb=${doctor.adb_path ?? 'missing'}`,
    );
  }

  let imageCacheHit = false;
  let snapshotCacheHit = false;
  let snapshotCacheKey: string | undefined;

  if (inputs.image) {
    const img = await restoreOrPullImage(inputs, platform, cacheDir);
    imageCacheHit = img.cacheHit;

    if (options.useSnapshot) {
      snapshotCacheKey = buildSnapshotCacheKey({
        prefix: inputs.cacheKeyPrefix,
        os: platform.os,
        arch: inputs.arch || platform.arch,
        kernelVersion: platform.kernelVersion,
        cpuSignature: platform.cpuSignature,
        image: inputs.image,
        imageFingerprint: img.fingerprint,
        ram: inputs.ram,
        cpus: inputs.cpus,
        display: inputs.display || undefined,
        offline: inputs.offline,
      });

      if (inputs.cacheSnapshot) {
        snapshotCacheHit = await restoreSnapshotCache(cacheDir, snapshotCacheKey);
      }
    }
  }

  if (options.needDaemon) {
    await startDaemon(options.instances, inputs.ram);
    if (options.useSnapshot && inputs.image && !snapshotCacheHit) {
      await prewarmSnapshot(inputs);
      if (options.saveSnapshotOnMiss && inputs.cacheSnapshot && snapshotCacheKey) {
        await saveSnapshotCache(cacheDir, snapshotCacheKey);
      }
    }
  }

  return {
    platform,
    cacheDir,
    resolvedVersion,
    backend,
    imageCacheHit,
    snapshotCacheHit,
    snapshotCacheKey,
  };
}
