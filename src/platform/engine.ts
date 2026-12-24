import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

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
    const child = spawn(engineFile(), args, { stdio: ['ignore', 'pipe', 'pipe'], signal, killSignal: 'SIGKILL' });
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

function engineFile(): string {
  return process.env['SCIP_QUERY_ENGINE'] ?? join(engineFolder(), `scip-engine-${process.platform}-${process.arch}`);
}

let folder: string | undefined;

function engineFolder(): string {
  if (folder) return folder;
  for (let above = dirname(fileURLToPath(import.meta.url)); ; above = dirname(above)) {
    const candidate = join(above, 'vendor', 'engine');
    if (existsSync(candidate)) return (folder = candidate);
    if (above === dirname(above))
      throw new Error(
        'The indexing engine is missing. Reinstall scip-query, or run `npm run build:engine` in a checkout.',
      );
  }
}
