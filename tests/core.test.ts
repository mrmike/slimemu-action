import { describe, expect, it } from 'vitest';
import { buildImageCacheKey, buildSnapshotCacheKey } from '../src/shared/cache.js';
import { LeaseInfo } from '../src/shared/daemon.js';
import { buildShardEnv, runScriptsForLeases } from '../src/shared/exec.js';
import {
  parseBool,
  parsePositiveInt,
  parseShardMode,
  parseUploadLogsMode,
} from '../src/shared/inputs.js';
import { parseSha256Sums } from '../src/shared/install.js';
import { parseLinuxCpuSignature } from '../src/shared/platform.js';

describe('input parsing', () => {
  it('parses booleans and defaults', () => {
    expect(parseBool('', true)).toBe(true);
    expect(parseBool('true', false)).toBe(true);
    expect(parseBool('false', true)).toBe(false);
    expect(() => parseBool('maybe', false)).toThrow();
  });

  it('parses positive integers', () => {
    expect(parsePositiveInt('', 'ram')).toBeUndefined();
    expect(parsePositiveInt('1024', 'ram')).toBe(1024);
    expect(() => parsePositiveInt('0', 'instances')).toThrow();
    expect(() => parsePositiveInt('-2', 'cpus')).toThrow();
    expect(() => parsePositiveInt('2.5', 'cpus')).toThrow();
  });

  it('validates shard and upload-logs modes', () => {
    expect(parseShardMode('parallel')).toBe('parallel');
    expect(parseShardMode('shared')).toBe('shared');
    expect(() => parseShardMode('invalid')).toThrow();

    expect(parseUploadLogsMode('on-failure')).toBe('on-failure');
    expect(parseUploadLogsMode('always')).toBe('always');
    expect(parseUploadLogsMode('never')).toBe('never');
    expect(() => parseUploadLogsMode('sometimes')).toThrow();
  });
});

describe('platform & install helpers', () => {
  it('distinguishes Intel, AMD, and ARM Linux CPU models', () => {
    const amd =
      'processor\t: 0\nvendor_id\t: AuthenticAMD\nmodel name\t: AMD EPYC 7763 64-Core Processor\n';
    const intel =
      'processor\t: 0\nvendor_id\t: GenuineIntel\nmodel name\t: Intel(R) Xeon(R) Platinum 8370C CPU @ 2.80GHz\n';
    const arm = 'processor\t: 0\nCPU implementer\t: 0x41\nCPU part\t: 0xd4f\n';

    const amdSig = parseLinuxCpuSignature(amd);
    const intelSig = parseLinuxCpuSignature(intel);
    const armSig = parseLinuxCpuSignature(arm);

    expect(amdSig).toHaveLength(12);
    expect(amdSig).not.toBe(intelSig);
    expect(amdSig).not.toBe(armSig);
  });

  it('parses SHA256SUMS entries', () => {
    const sums = [
      'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa  slim-emu-x86_64-unknown-linux-gnu.tar.gz',
      'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb *slim-emu-aarch64-apple-darwin.tar.gz',
    ].join('\n');

    expect(parseSha256Sums(sums, 'slim-emu-x86_64-unknown-linux-gnu.tar.gz')).toBe(
      'a'.repeat(64),
    );
    expect(parseSha256Sums(sums, 'slim-emu-aarch64-apple-darwin.tar.gz')).toBe(
      'b'.repeat(64),
    );
    expect(parseSha256Sums(sums, 'missing.tar.gz')).toBeUndefined();
  });
});

describe('cache keys', () => {
  it('builds distinct image and snapshot cache keys', () => {
    const imgKey = buildImageCacheKey({
      prefix: 'slim-emu',
      os: 'linux',
      arch: 'x86_64',
      image: 'android-36',
    });
    expect(imgKey).toBe('slim-emu-img-linux-x86_64-android-36-latest');

    const snapA = buildSnapshotCacheKey({
      prefix: 'slim-emu',
      os: 'linux',
      arch: 'x86_64',
      kernelVersion: '6.8.0-1018-azure',
      cpuSignature: 'aaa111222333',
      image: 'android-36',
      imageFingerprint: 'fp1234',
      ram: 1024,
      cpus: 2,
      offline: true,
    });
    const snapB = buildSnapshotCacheKey({
      prefix: 'slim-emu',
      os: 'linux',
      arch: 'x86_64',
      kernelVersion: '6.8.0-1018-azure',
      cpuSignature: 'bbb444555666',
      image: 'android-36',
      imageFingerprint: 'fp1234',
      ram: 1024,
      cpus: 2,
      offline: true,
    });
    expect(snapA).not.toBe(snapB);
  });
});

describe('parallel shard execution', () => {
  const mockLeases: LeaseInfo[] = [
    {
      lease_id: 'lease-1',
      adb_serial: '127.0.0.1:41001',
      agent_socket: '/tmp/lease-1/agent.sock',
      ram_mb: 1024,
      backend: 'crosvm',
      restored_from_snapshot: true,
    },
    {
      lease_id: 'lease-2',
      adb_serial: '127.0.0.1:41002',
      agent_socket: '/tmp/lease-2/agent.sock',
      ram_mb: 1024,
      backend: 'crosvm',
      restored_from_snapshot: true,
    },
  ];

  it('populates per-shard environment variables', () => {
    const env = buildShardEnv(mockLeases, 1);
    expect(env.ANDROID_SERIAL).toBe('127.0.0.1:41002');
    expect(env.SLIM_EMU_LEASE_ID).toBe('lease-2');
    expect(env.SLIM_EMU_SHARD_INDEX).toBe('1');
    expect(env.SLIM_EMU_SHARD_TOTAL).toBe('2');
    expect(env.SLIM_EMU_SERIALS).toBe('127.0.0.1:41001,127.0.0.1:41002');
  });

  it('runs parallel shards and propagates failure exit code', async () => {
    const okRes = await runScriptsForLeases(
      mockLeases,
      'test -n "$ANDROID_SERIAL" && test "$SLIM_EMU_SHARD_TOTAL" = "2"',
      process.cwd(),
      'parallel',
    );
    expect(okRes.exitCode).toBe(0);
    expect(okRes.results).toHaveLength(2);

    const failRes = await runScriptsForLeases(
      mockLeases,
      'if [ "$SLIM_EMU_SHARD_INDEX" = "1" ]; then exit 7; fi',
      process.cwd(),
      'parallel',
    );
    expect(failRes.exitCode).toBe(7);
  });
});
