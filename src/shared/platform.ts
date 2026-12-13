import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as core from '@actions/core';
import * as exec from '@actions/exec';
import * as io from '@actions/io';

export interface HostPlatform {
  os: 'linux' | 'darwin';
  arch: 'x86_64' | 'arm64';
  rustTarget: string;
  kernelVersion: string;
  cpuSignature: string;
}

export function parseLinuxCpuSignature(cpuinfo: string): string {
  let vendor = '';
  let modelName = '';
  let implementer = '';
  let part = '';

  for (const line of cpuinfo.split('\n')) {
    const idx = line.indexOf(':');
    if (idx === -1) continue;
    const key = line.slice(0, idx).trim();
    const val = line.slice(idx + 1).trim();
    if (!val) continue;

    if (key === 'vendor_id' && !vendor) vendor = val;
    else if (key === 'model name' && !modelName) modelName = val;
    else if (key === 'CPU implementer' && !implementer) implementer = val;
    else if (key === 'CPU part' && !part) part = val;

    if (vendor && modelName) break;
    if (implementer && part) break;
  }

  let raw = 'unknown';
  if (modelName) {
    raw = vendor ? `${vendor}|${modelName}` : modelName;
  } else if (implementer && part) {
    raw = `arm|${implementer}|${part}`;
  }

  return crypto.createHash('sha256').update(raw).digest('hex').slice(0, 12);
}

export function detectPlatform(): HostPlatform {
  const platform = os.platform();
  const nodeArch = os.arch();

  if (platform === 'darwin') {
    if (nodeArch !== 'arm64') {
      throw new Error(
        `SlimEmu on macOS requires Apple Silicon (arm64); detected ${nodeArch}`,
      );
    }
    return {
      os: 'darwin',
      arch: 'arm64',
      rustTarget: 'aarch64-apple-darwin',
      kernelVersion: os.release(),
      cpuSignature: 'apple-silicon',
    };
  }

  if (platform === 'linux') {
    let arch: 'x86_64' | 'arm64';
    let rustTarget: string;
    if (nodeArch === 'x64') {
      arch = 'x86_64';
      rustTarget = 'x86_64-unknown-linux-gnu';
    } else if (nodeArch === 'arm64') {
      arch = 'arm64';
      rustTarget = 'aarch64-unknown-linux-gnu';
    } else {
      throw new Error(`Unsupported Linux architecture: ${nodeArch}`);
    }

    let cpuSignature = 'unknown';
    try {
      const cpuinfo = fs.readFileSync('/proc/cpuinfo', 'utf8');
      cpuSignature = parseLinuxCpuSignature(cpuinfo);
    } catch {
      // Fallback to unknown if /proc/cpuinfo is unreadable.
    }

    return {
      os: 'linux',
      arch,
      rustTarget,
      kernelVersion: os.release(),
      cpuSignature,
    };
  }

  throw new Error(
    `Unsupported OS: ${platform} (SlimEmu supports Linux KVM and macOS 14+ Apple Silicon)`,
  );
}

export function getSlimEmuCacheDir(): string {
  if (process.env.SLIM_EMU_CACHE_DIR) {
    return process.env.SLIM_EMU_CACHE_DIR;
  }
  const home = os.homedir();
  if (os.platform() === 'darwin') {
    return path.join(home, 'Library', 'Caches', 'slim-emu');
  }
  const xdg = process.env.XDG_CACHE_HOME || path.join(home, '.cache');
  return path.join(xdg, 'slim-emu');
}

async function ensureDeviceAccess(options: {
  devicePath: string;
  udevRuleFile: string;
  udevRule: string;
  udevNameMatch: string;
  modprobeModule?: string;
  missingWarning: string;
}): Promise<void> {
  if (!fs.existsSync(options.devicePath) && options.modprobeModule) {
    core.info(
      `${options.devicePath} not found; loading kernel module ${options.modprobeModule}...`,
    );
    await exec.exec('sudo', ['modprobe', options.modprobeModule], {
      ignoreReturnCode: true,
    });
  }

  if (!fs.existsSync(options.devicePath)) {
    core.warning(options.missingWarning);
    return;
  }

  try {
    fs.accessSync(options.devicePath, fs.constants.R_OK | fs.constants.W_OK);
    core.info(`${options.devicePath} is already readable and writable.`);
    return;
  } catch {
    core.info(
      `Granting current runner user read/write access to ${options.devicePath}...`,
    );
  }

  await exec.exec('sudo', ['tee', options.udevRuleFile], {
    input: Buffer.from(options.udevRule),
    silent: true,
  });
  await exec.exec('sudo', ['udevadm', 'control', '--reload-rules'], {
    ignoreReturnCode: true,
  });
  await exec.exec(
    'sudo',
    ['udevadm', 'trigger', `--name-match=${options.udevNameMatch}`],
    {
      ignoreReturnCode: true,
    },
  );
  await exec.exec('sudo', ['chmod', '0666', options.devicePath], {
    ignoreReturnCode: true,
  });
}

export async function ensureKvmAccess(): Promise<void> {
  if (os.platform() !== 'linux') return;

  await ensureDeviceAccess({
    devicePath: '/dev/kvm',
    udevRuleFile: '/etc/udev/rules.d/99-kvm4all.rules',
    udevRule:
      'KERNEL=="kvm", GROUP="kvm", MODE="0666", OPTIONS+="static_node=kvm"\n',
    udevNameMatch: 'kvm',
    missingWarning:
      '/dev/kvm does not exist on this runner. Hardware virtualization (KVM) is required for SlimEmu on Linux.',
  });

  await ensureDeviceAccess({
    devicePath: '/dev/vhost-vsock',
    udevRuleFile: '/etc/udev/rules.d/99-vhost-vsock4all.rules',
    udevRule:
      'KERNEL=="vhost-vsock", GROUP="kvm", MODE="0666", OPTIONS+="static_node=vhost-vsock"\n',
    udevNameMatch: 'vhost-vsock',
    modprobeModule: 'vhost_vsock',
    missingWarning:
      '/dev/vhost-vsock does not exist on this runner. VirtIO-vsock (vhost_vsock) is required for SlimEmu ADB and agent communication on Linux.',
  });
}

export async function ensureLinuxRuntimeDeps(): Promise<void> {
  if (os.platform() !== 'linux') return;

  const missingPackages: string[] = [];
  if (!(await io.which('zstd', false))) {
    missingPackages.push('zstd');
  }
  if (!(await io.which('qemu-img', false))) {
    missingPackages.push('qemu-utils');
  }

  if (missingPackages.length === 0) {
    core.info('Linux runtime dependencies (zstd, qemu-img) are already installed.');
    return;
  }

  core.info(`Installing Linux runtime dependencies: ${missingPackages.join(', ')}`);
  await exec.exec('sudo', ['apt-get', 'update', '-qq']);
  await exec.exec('sudo', [
    'env',
    'DEBIAN_FRONTEND=noninteractive',
    'apt-get',
    'install',
    '-y',
    '-qq',
    '--no-install-recommends',
    ...missingPackages,
  ]);
}
