import { spawn } from 'node:child_process';
import * as core from '@actions/core';
import { LeaseInfo } from './daemon.js';
import { ShardMode } from './inputs.js';

export interface ShardResult {
  shardIndex: number;
  leaseId: string;
  adbSerial: string;
  exitCode: number;
}

export function buildShardEnv(
  leases: LeaseInfo[],
  shardIndex: number,
): Record<string, string> {
  const lease = leases[shardIndex];
  const serials = leases.map((l) => l.adb_serial).join(',');
  return {
    ANDROID_SERIAL: lease.adb_serial,
    SLIM_EMU_LEASE_ID: lease.lease_id,
    SLIM_EMU_AGENT_SOCKET: lease.agent_socket,
    SLIM_EMU_SERIALS: serials,
    SLIM_EMU_LEASES_JSON: JSON.stringify(leases),
    SLIM_EMU_SHARD_INDEX: String(shardIndex),
    SLIM_EMU_SHARD_TOTAL: String(leases.length),
  };
}

function runShellScript(
  script: string,
  cwd: string,
  extraEnv: Record<string, string>,
  prefix?: string,
): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn('bash', ['-eo', 'pipefail', '-c', script], {
      cwd,
      env: { ...process.env, ...extraEnv },
      stdio: prefix ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    });

    if (prefix && child.stdout && child.stderr) {
      let stdoutBuf = '';
      let stderrBuf = '';

      const flushLines = (
        chunk: Buffer,
        buf: string,
        writer: (line: string) => void,
      ): string => {
        const text = buf + chunk.toString('utf8');
        const lines = text.split('\n');
        const remainder = lines.pop() ?? '';
        for (const line of lines) {
          writer(`${prefix} ${line}`);
        }
        return remainder;
      };

      child.stdout.on('data', (chunk: Buffer) => {
        stdoutBuf = flushLines(chunk, stdoutBuf, (l) => process.stdout.write(`${l}\n`));
      });
      child.stderr.on('data', (chunk: Buffer) => {
        stderrBuf = flushLines(chunk, stderrBuf, (l) => process.stderr.write(`${l}\n`));
      });
      child.on('close', (code) => {
        if (stdoutBuf) process.stdout.write(`${prefix} ${stdoutBuf}\n`);
        if (stderrBuf) process.stderr.write(`${prefix} ${stderrBuf}\n`);
        resolve(code ?? 1);
      });
    } else {
      child.on('close', (code) => resolve(code ?? 1));
    }

    child.on('error', (err) => reject(err));
  });
}

export async function runScriptsForLeases(
  leases: LeaseInfo[],
  script: string,
  cwd: string,
  shardMode: ShardMode,
): Promise<{ exitCode: number; results: ShardResult[] }> {
  if (leases.length === 0) {
    throw new Error('No emulator leases available to execute script.');
  }

  if (leases.length === 1 || shardMode === 'shared') {
    const env = buildShardEnv(leases, 0);
    core.info(
      leases.length === 1
        ? `Running script against ${leases[0].adb_serial}...`
        : `Running shared script with ${leases.length} emulators (${env.SLIM_EMU_SERIALS})...`,
    );
    const exitCode = await runShellScript(script, cwd, env);
    return {
      exitCode,
      results: [
        {
          shardIndex: 0,
          leaseId: leases[0].lease_id,
          adbSerial: leases[0].adb_serial,
          exitCode,
        },
      ],
    };
  }

  core.info(`Running ${leases.length} parallel test shards...`);
  const results = await Promise.all(
    leases.map(async (lease, index): Promise<ShardResult> => {
      const env = buildShardEnv(leases, index);
      const prefix = `[shard ${index + 1}/${leases.length} ${lease.adb_serial}]`;
      const exitCode = await runShellScript(script, cwd, env, prefix);
      return {
        shardIndex: index,
        leaseId: lease.lease_id,
        adbSerial: lease.adb_serial,
        exitCode,
      };
    }),
  );

  const firstFailure = results.find((r) => r.exitCode !== 0);
  return {
    exitCode: firstFailure ? firstFailure.exitCode : 0,
    results,
  };
}
