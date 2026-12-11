import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as cache from '@actions/cache';
import * as core from '@actions/core';
import * as exec from '@actions/exec';
import { SetupInputs } from './inputs.js';
import { HostPlatform } from './platform.js';

function sanitizeSegment(value: string): string {
  return value.replace(/[^a-zA-Z0-9._-]/g, '_');
}

export function buildImageCacheKey(params: {
  prefix: string;
  os: string;
  arch: string;
  image: string;
  imageSha256?: string;
  registry?: string;
}): string {
  const parts = [
    sanitizeSegment(params.prefix),
    'img',
    sanitizeSegment(params.os),
    sanitizeSegment(params.arch),
    sanitizeSegment(params.image),
  ];
  if (params.imageSha256) {
    parts.push(params.imageSha256.slice(0, 12));
  } else if (params.registry) {
    const regHash = crypto
      .createHash('sha256')
      .update(params.registry)
      .digest('hex')
      .slice(0, 8);
    parts.push(regHash);
  } else {
    parts.push('latest');
  }
  return parts.join('-');
}

export function buildSnapshotCacheKey(params: {
  prefix: string;
  os: string;
  arch: string;
  kernelVersion: string;
  cpuSignature: string;
  image: string;
  imageFingerprint: string;
  ram?: number;
  cpus: number;
  display?: string;
  offline: boolean;
}): string {
  const cfgPayload = [
    params.os,
    params.arch,
    params.kernelVersion,
    params.cpuSignature,
    params.image,
    params.imageFingerprint,
    params.ram ? String(params.ram) : 'default',
    String(params.cpus),
    params.display || 'default',
    params.offline ? 'offline' : 'nat',
  ].join('|');
  const cfgHash = crypto.createHash('sha256').update(cfgPayload).digest('hex').slice(0, 16);
  return [
    sanitizeSegment(params.prefix),
    'snap',
    sanitizeSegment(params.os),
    sanitizeSegment(params.arch),
    sanitizeSegment(params.image),
    cfgHash,
  ].join('-');
}

export function computeImageBundleFingerprint(imageDir: string): string {
  const manifestPath = path.join(imageDir, 'manifest.json');
  if (fs.existsSync(manifestPath)) {
    const raw = fs.readFileSync(manifestPath);
    return crypto.createHash('sha256').update(raw).digest('hex').slice(0, 16);
  }
  return 'unmanifested';
}

export async function restoreOrPullImage(
  inputs: SetupInputs,
  platform: HostPlatform,
  cacheDir: string,
): Promise<{ imageDir: string; cacheHit: boolean; fingerprint: string }> {
  // If user passed an existing local bundle directory path, use it directly.
  if (fs.existsSync(inputs.image) && fs.statSync(inputs.image).isDirectory()) {
    const absDir = path.resolve(inputs.image);
    return {
      imageDir: absDir,
      cacheHit: true,
      fingerprint: computeImageBundleFingerprint(absDir),
    };
  }

  const targetArch = inputs.arch || platform.arch;
  const imageDir = path.join(cacheDir, 'images', inputs.image);
  const cacheKey = buildImageCacheKey({
    prefix: inputs.cacheKeyPrefix,
    os: platform.os,
    arch: targetArch,
    image: inputs.image,
    imageSha256: inputs.imageSha256 || undefined,
    registry: inputs.registry || undefined,
  });

  let cacheHit = false;
  if (inputs.cacheImage && cache.isFeatureAvailable()) {
    try {
      const hitKey = await cache.restoreCache([imageDir], cacheKey);
      if (hitKey && fs.existsSync(imageDir)) {
        cacheHit = true;
        core.info(`Restored SlimEmu image "${inputs.image}" from cache (${hitKey}).`);
      }
    } catch (err) {
      core.warning(`Failed to restore image cache: ${String(err)}`);
    }
  }

  if (!cacheHit) {
    const args = ['image', 'pull', inputs.image];
    if (inputs.arch) args.push('--arch', inputs.arch);
    if (inputs.registry) {
      args.push('--registry', inputs.registry);
    } else if (inputs.imageSource) {
      args.push('--source', inputs.imageSource);
    }
    if (inputs.imageSha256) args.push('--sha256', inputs.imageSha256);
    if (inputs.publicKey) args.push('--public-key', inputs.publicKey);
    if (inputs.insecureSkipVerify) args.push('--insecure-skip-verify');

    core.info(`Pulling SlimEmu image "${inputs.image}"...`);
    await exec.exec('slim-emu', args);

    if (inputs.cacheImage && cache.isFeatureAvailable() && fs.existsSync(imageDir)) {
      try {
        await cache.saveCache([imageDir], cacheKey);
        core.info(`Saved SlimEmu image "${inputs.image}" to cache (${cacheKey}).`);
      } catch (err) {
        // Ignore ReserveCacheError when parallel matrix jobs save the same key concurrently.
        core.info(`Skipping image cache save: ${String(err)}`);
      }
    }
  }

  return {
    imageDir,
    cacheHit,
    fingerprint: computeImageBundleFingerprint(imageDir),
  };
}

export async function restoreSnapshotCache(
  cacheDir: string,
  snapshotCacheKey: string,
): Promise<boolean> {
  if (!cache.isFeatureAvailable()) return false;
  const snapshotsDir = path.join(cacheDir, 'snapshots');
  try {
    const hitKey = await cache.restoreCache([snapshotsDir], snapshotCacheKey);
    if (hitKey && fs.existsSync(snapshotsDir)) {
      core.info(`Restored SlimEmu golden snapshot from cache (${hitKey}).`);
      return true;
    }
  } catch (err) {
    core.warning(`Failed to restore snapshot cache: ${String(err)}`);
  }
  return false;
}

export async function saveSnapshotCache(
  cacheDir: string,
  snapshotCacheKey: string,
): Promise<void> {
  if (!cache.isFeatureAvailable()) return;
  const snapshotsDir = path.join(cacheDir, 'snapshots');
  if (!fs.existsSync(snapshotsDir)) return;
  try {
    await cache.saveCache([snapshotsDir], snapshotCacheKey);
    core.info(`Saved SlimEmu golden snapshot to cache (${snapshotCacheKey}).`);
  } catch (err) {
    core.info(`Skipping snapshot cache save: ${String(err)}`);
  }
}
