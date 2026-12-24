import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isRecordObject } from '../domain/record-validation.js';
import { cliVersion } from '../platform/cli-version.js';

const DAY = 24 * 60 * 60 * 1000;

interface LastCheck {
  checkedAt: number;
  latestVersion: string | null;
}

/**
 * Once a day, ask npm for the latest version. Another process does that, so
 * that no command waits for the network, and a later command prints the answer.
 */
export function announceUpdate(env: NodeJS.ProcessEnv = process.env): void {
  if (env['SCIP_QUERY_UPDATE_CHECK'] === '0' || env['NO_UPDATE_NOTIFIER']) return;
  const folder = join(env['XDG_CACHE_HOME'] || join(homedir(), '.cache'), 'scip-query');
  const last = readLastCheck(folder);
  if (last?.latestVersion && isNewerVersion(last.latestVersion, cliVersion)) {
    console.error(
      `scip-query ${last.latestVersion} is out; this is ${cliVersion}. To update: npm install -g scip-query`,
    );
  }
  if (last && Math.abs(Date.now() - last.checkedAt) < DAY) return;
  // Written first, so that commands started meanwhile do not ask as well.
  if (!writeLastCheck(folder, { checkedAt: Date.now(), latestVersion: last?.latestVersion ?? null })) return;
  const child = spawn(process.execPath, [fileURLToPath(new URL('./update-check.js', import.meta.url)), folder], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  });
  child.on('error', () => {});
  child.unref();
}

const checkFile = (folder: string): string => join(folder, 'update-check.json');

function readLastCheck(folder: string): LastCheck | undefined {
  try {
    const last: unknown = JSON.parse(readFileSync(checkFile(folder), 'utf8'));
    if (!isRecordObject(last) || typeof last['checkedAt'] !== 'number') return undefined;
    const latest = last['latestVersion'];
    return { checkedAt: last['checkedAt'], latestVersion: typeof latest === 'string' ? latest : null };
  } catch {
    return undefined;
  }
}

export function writeLastCheck(folder: string, last: LastCheck): boolean {
  try {
    mkdirSync(folder, { recursive: true });
    writeFileSync(checkFile(folder), `${JSON.stringify(last)}\n`);
    return true;
  } catch {
    return false;
  }
}

export function isNewerVersion(candidate: string, current: string): boolean {
  const [one, other] = [versionParts(candidate), versionParts(current)];
  if (!one || !other) return false;
  const at = one.findIndex((part, index) => part !== other[index]);
  return at >= 0 && one[at]! > other[at]!;
}

const versionParts = (version: string): number[] | undefined =>
  /^v?(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/.exec(version)?.slice(1).map(Number);
