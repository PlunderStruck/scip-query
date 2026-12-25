import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { packageFolder } from './package.js';

const ENGINE_SOURCE = /\.(?:[cm]?[jt]s|[jt]sx)$/;

/** Whether the engine reads files of this kind itself. */
export const isEngineSource = (path: string): boolean => ENGINE_SOURCE.test(path);

/** Changes whenever the engine may give different answers. */
export function engineVersion(): string {
  return readFileSync(join(engineFolder(), 'VERSION'), 'utf8').trim();
}

/** What the engine prints, once it is done. */
export function runEngineCommand(args: readonly string[], signal?: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(engineFile(), args, {
      env: engineEnvironment(),
      stdio: ['ignore', 'pipe', 'pipe'],
      signal,
      killSignal: 'SIGKILL',
    });
    let output = '';
    let errors = '';
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => (output += chunk));
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => (errors += chunk));
    child.once('error', reject);
    child.once('close', (code, killed) => {
      if (code === 0) resolve(output);
      else reject(new Error(`The indexing engine stopped (${killed ?? `exit code ${code}`}). ${errors.trim()}`));
    });
  });
}

/** Runs the engine on files that exist only for this, given by their path in a new folder. */
export function runEngineOnFiles(
  files: Iterable<readonly [path: string, text: string]>,
  args: (folder: string) => readonly string[],
): string {
  const folder = mkdtempSync(join(tmpdir(), 'scip-query-'));
  try {
    for (const [path, text] of files) {
      const place = join(folder, path);
      mkdirSync(dirname(place), { recursive: true });
      writeFileSync(place, text);
    }
    return execFileSync(engineFile(), args(folder), {
      encoding: 'utf8',
      env: engineEnvironment(),
      maxBuffer: 1024 ** 3,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/** A list the engine reads. A path with a line break in it cannot be handed over. */
export const pathPerLine = (paths: Iterable<string>): string =>
  [...paths].filter((path) => !path.includes('\n')).join('\n');

/**
 * Asks the C library of Linux for memory in large pieces. It takes 4 KB at a time otherwise, and all threads wait
 * while one of them does. That is a tenth of the time of a large index. What somebody set themselves comes last and wins.
 */
const engineEnvironment = (): NodeJS.ProcessEnv => ({
  ...process.env,
  GLIBC_TUNABLES: ['glibc.malloc.hugetlb=1', 'glibc.malloc.top_pad=67108864', process.env['GLIBC_TUNABLES']]
    .filter(Boolean)
    .join(':'),
});

const PLATFORMS = ['linux-x64', 'linux-arm64', 'darwin-x64', 'darwin-arm64', 'win32-x64'];

function engineFile(): string {
  const chosen = process.env['SCIP_QUERY_ENGINE'];
  if (chosen) return chosen;
  // Windows runs programs for x64 on ARM too.
  const platform = process.platform === 'win32' ? 'win32-x64' : `${process.platform}-${process.arch}`;
  if (!PLATFORMS.includes(platform))
    throw new Error(`scip-query cannot index on ${platform}. It runs on ${PLATFORMS.join(', ')}.`);
  const variant = process.platform === 'win32' ? '.exe' : usesGlibc() ? '' : '-musl';
  return join(engineFolder(), `scip-engine-${platform}${variant}`);
}

/** The build for glibc is faster. The other one needs nothing from the system, so it runs on every Linux. */
const usesGlibc = (): boolean =>
  process.platform !== 'linux' ||
  existsSync(process.arch === 'arm64' ? '/lib/ld-linux-aarch64.so.1' : '/lib64/ld-linux-x86-64.so.2');

function engineFolder(): string {
  const folder = join(packageFolder, 'vendor', 'engine');
  if (existsSync(folder)) return folder;
  throw new Error('The indexing engine is missing. Reinstall scip-query, or run `npm run build:engine` in a checkout.');
}
