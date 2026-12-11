import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as core from '@actions/core';
import * as exec from '@actions/exec';
import * as tc from '@actions/tool-cache';
import { HostPlatform } from './platform.js';

const DEFAULT_REPO = 'mrmike/slimemu';

export function parseSha256Sums(content: string, archiveName: string): string | undefined {
  for (const line of content.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const match = trimmed.match(/^([0-9a-fA-F]{64})\s+\*?(.+)$/);
    if (match && match[2].trim() === archiveName) {
      return match[1].toLowerCase();
    }
  }
  return undefined;
}

export function sha256File(filePath: string): string {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

export async function installSlimEmu(
  version: string,
  platform: HostPlatform,
  token: string,
): Promise<{ installDir: string; resolvedVersion: string }> {
  const repo = process.env.SLIM_EMU_REPO || DEFAULT_REPO;
  const normalizedVersion = version.trim() || 'latest';
  const archiveName = `slim-emu-${platform.rustTarget}.tar.gz`;

  const baseUrl =
    normalizedVersion === 'latest'
      ? `https://github.com/${repo}/releases/latest/download`
      : `https://github.com/${repo}/releases/download/${normalizedVersion}`;

  const auth = token ? `Bearer ${token}` : undefined;

  core.info(`Downloading ${archiveName} from ${baseUrl}...`);
  const archivePath = await tc.downloadTool(`${baseUrl}/${archiveName}`, undefined, auth);

  // Verify SHA-256 against SHA256SUMS when published alongside the release.
  try {
    const sumsPath = await tc.downloadTool(`${baseUrl}/SHA256SUMS`, undefined, auth);
    const sumsContent = fs.readFileSync(sumsPath, 'utf8');
    const expected = parseSha256Sums(sumsContent, archiveName);
    if (expected) {
      const actual = sha256File(archivePath);
      if (actual !== expected) {
        throw new Error(
          `SHA-256 mismatch for ${archiveName}: expected ${expected}, got ${actual}`,
        );
      }
      core.info(`Verified SHA-256 checksum for ${archiveName}.`);
    }
  } catch (err) {
    if (err instanceof Error && err.message.startsWith('SHA-256 mismatch')) {
      throw err;
    }
    core.debug(`SHA256SUMS check skipped: ${String(err)}`);
  }

  const extractedDir = await tc.extractTar(archivePath);
  const installDir = path.join(os.homedir(), '.local', 'bin');
  fs.mkdirSync(installDir, { recursive: true });

  for (const binName of ['slim-emu', 'slim-emud', 'crosvm', 'slim-emu-vz']) {
    const src = path.join(extractedDir, binName);
    if (fs.existsSync(src)) {
      const dst = path.join(installDir, binName);
      fs.copyFileSync(src, dst);
      fs.chmodSync(dst, 0o755);
      core.info(`Installed ${binName} -> ${dst}`);
    }
  }

  // Re-apply ad-hoc virtualization entitlement on macOS if bundled.
  const vzBin = path.join(installDir, 'slim-emu-vz');
  const vzEntitlements = path.join(extractedDir, 'slim-emu-vz.entitlements');
  if (
    platform.os === 'darwin' &&
    fs.existsSync(vzBin) &&
    fs.existsSync(vzEntitlements)
  ) {
    await exec.exec(
      'codesign',
      ['--entitlements', vzEntitlements, '--force', '-s', '-', vzBin],
      { ignoreReturnCode: true, silent: true },
    );
  }

  core.addPath(installDir);

  let versionOut = '';
  await exec.exec(path.join(installDir, 'slim-emu'), ['--version'], {
    listeners: {
      stdout: (data) => {
        versionOut += data.toString();
      },
    },
    silent: true,
  });
  const resolvedVersion = versionOut.trim() || normalizedVersion;
  core.info(`Using ${resolvedVersion}`);

  return { installDir, resolvedVersion };
}
