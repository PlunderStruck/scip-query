import { type ChildProcess, spawn } from 'node:child_process';
import { join } from 'node:path';
import { TEST_BUILD } from './build-cli.js';

export interface Outcome {
  code: number | null;
  signal: NodeJS.Signals | null;
  out: string;
  err: string;
}

export interface Running {
  child: ChildProcess;
  done: Promise<Outcome>;
}

/** The command line as a process, with nothing of whoever runs the tests: no settings, no home folder, no cache. */
export function startCli(
  project: { root: string; cache: string; home: string },
  args: readonly string[],
  env: Readonly<Record<string, string>> = {},
  input?: string,
): Running {
  const child = spawn(process.execPath, [join(TEST_BUILD, 'cli.js'), ...args], {
    cwd: project.root,
    env: {
      PATH: process.env['PATH'],
      SystemRoot: process.env['SystemRoot'],
      HOME: project.home,
      USERPROFILE: project.home,
      SCIP_QUERY_CACHE_DIR: project.cache,
      NO_UPDATE_NOTIFIER: '1',
      ...env,
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  child.stdin.end(input);
  let out = '';
  let err = '';
  child.stdout.setEncoding('utf8').on('data', (text: string) => (out += text));
  child.stderr.setEncoding('utf8').on('data', (text: string) => (err += text));
  const done = new Promise<Outcome>((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code, signal) => resolve({ code, signal, out, err }));
  });
  return { child, done };
}

export const runCli = (...given: Parameters<typeof startCli>): Promise<Outcome> => startCli(...given).done;
