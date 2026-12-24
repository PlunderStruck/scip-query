/** Runs a project's own Rust, Go, Python and Clojure checks on a copy that has the edits in it. */
import { spawnSync } from 'node:child_process';
import {
  constants,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, extname, join, relative } from 'node:path';
import { binaryAvailable } from '../../platform/binary.js';
import { projectFiles } from '../../platform/project-listing.js';
import type { FileEdits } from './removal-edits.js';

const CHECK_TIMEOUT_MS = 300_000;
const MAX_OUTPUT_BYTES = 32 * 1024 * 1024;
const MAX_REPORTED_ERRORS = 12;

interface ProjectChecker {
  /** The command, for people. */
  label: string;
  binary: string;
  args: readonly string[];
  /** File endings it looks at. */
  covers: readonly string[];
  env?: NodeJS.ProcessEnv;
  readErrors(output: string): CheckerError[];
}

interface CheckerError {
  file: string;
  line?: number;
  message: string;
}

export interface CheckerOutcome {
  checker: string;
  /** Errors the project did not have before the edits. */
  errors: string[];
}

/** The checks a project's manifests call for, as far as their programs are installed. */
export function detectCheckers(root: string): ProjectChecker[] {
  const has = (name: string) => existsSync(join(root, name));
  const checkers: ProjectChecker[] = [];
  if (has('go.mod'))
    checkers.push({
      label: 'go build ./...',
      binary: 'go',
      args: ['build', './...'],
      covers: ['.go'],
      readErrors: readTextErrors,
    });
  if (['pyproject.toml', 'setup.py', 'requirements.txt'].some(has)) checkers.push(...pythonChecker());
  if (['deps.edn', 'project.clj', 'bb.edn', 'shadow-cljs.edn'].some(has)) checkers.push(...clojureChecker(root));
  for (const manifest of cargoManifests(root))
    checkers.push({
      label: `cargo check --quiet --manifest-path ${manifest}`,
      binary: 'cargo',
      args: ['check', '--quiet', '--message-format', 'json', '--manifest-path', manifest],
      covers: ['.rs'],
      // Building the dependencies again would take minutes.
      env: { ...process.env, CARGO_TARGET_DIR: join(root, dirname(manifest), 'target') },
      readErrors: readCargoErrors,
    });
  return checkers;
}

function pythonChecker(): ProjectChecker[] {
  const covers = ['.py'];
  if (binaryAvailable('ruff')) {
    // Undefined names are what a deletion leaves behind.
    const args = ['check', '--quiet', '--select', 'E9,F821,F822', '.'];
    return [
      {
        label: `ruff ${args.join(' ')}`,
        binary: 'ruff',
        args: [...args, '--output-format', 'json'],
        covers,
        readErrors: readRuffErrors,
      },
    ];
  }
  if (!binaryAvailable('python3')) return [];
  const args = ['-m', 'compileall', '-q', '.'];
  return [
    { label: 'python3 -m compileall (syntax only)', binary: 'python3', args, covers, readErrors: readTextErrors },
  ];
}

function clojureChecker(root: string): ProjectChecker[] {
  const local = join(root, 'node_modules', '.bin', 'clj-kondo');
  const binary = existsSync(local) ? local : binaryAvailable('clj-kondo') ? 'clj-kondo' : undefined;
  if (!binary) return [];
  const args = ['--lint', '.', '--config', '{:output {:format :json}}'];
  return [
    { label: 'clj-kondo --lint .', binary, args, covers: ['.clj', '.cljs', '.cljc'], readErrors: readKondoErrors },
  ];
}

/** A workspace at the root covers its members. Otherwise look one folder down, as in `src-tauri/`. */
function cargoManifests(root: string): string[] {
  if (existsSync(join(root, 'Cargo.toml'))) return ['Cargo.toml'];
  return readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name !== 'node_modules' && !entry.name.startsWith('.'))
    .map(({ name }) => `${name}/Cargo.toml`)
    .filter((manifest) => existsSync(join(root, manifest)));
}

/** Runs the checkers that cover an edited file, on the working tree with and without the edits. */
export function checkWithTools(root: string, edits: FileEdits, checkers: readonly ProjectChecker[]): CheckerOutcome[] {
  const endings = new Set([...edits.keys()].map((file) => extname(file)));
  const wanted = checkers.filter(({ covers }) => covers.some((ending) => endings.has(ending)));
  if (wanted.length === 0) return [];
  const copy = mkdtempSync(join(tmpdir(), 'scip-query-cleanup-'));
  try {
    for (const file of projectFiles(root)) {
      mkdirSync(dirname(join(copy, file)), { recursive: true });
      copyFileSync(join(root, file), join(copy, file), constants.COPYFILE_FICLONE);
    }
    const before = new Map(wanted.map((checker) => [checker, errorsOf(checker, copy)]));
    for (const [file, text] of edits) {
      if (text === null) rmSync(join(copy, file), { force: true });
      else writeFileSync(join(copy, file), text);
    }
    return wanted.map((checker) => ({
      checker: checker.label,
      errors: newErrors(before.get(checker)!, errorsOf(checker, copy)).slice(0, MAX_REPORTED_ERRORS),
    }));
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
}

function errorsOf(checker: ProjectChecker, folder: string): CheckerError[] {
  const { status, stdout, stderr, error } = spawnSync(checker.binary, checker.args, {
    cwd: folder,
    encoding: 'utf-8',
    timeout: CHECK_TIMEOUT_MS,
    killSignal: 'SIGKILL',
    env: checker.env ?? process.env,
    maxBuffer: MAX_OUTPUT_BYTES,
  });
  if (status === 0) return [];
  const output = `${stdout ?? ''}\n${stderr ?? ''}`;
  const errors = checker
    .readErrors(output)
    .map((one) => ({ ...one, file: one.file && relative(folder, join(folder, one.file)) }));
  if (errors.length > 0) return errors;
  const lines = output.split('\n').filter((line) => line.trim() !== '');
  return [{ file: '', message: error ? String(error) : `exited with ${status}: ${lines.slice(-10).join(' | ')}` }];
}

/** Errors beyond those known. Edits move lines, so an error counts as known by its file and message. */
function newErrors(known: readonly CheckerError[], found: readonly CheckerError[]): string[] {
  const key = ({ file, message }: CheckerError) => `${file} ${message}`;
  const left = known.map(key);
  return found.flatMap((error) => {
    const index = left.indexOf(key(error));
    if (index !== -1) {
      left.splice(index, 1);
      return [];
    }
    const place = error.file && `${error.file}${error.line === undefined ? '' : `:${error.line}`}: `;
    return [`${place}${error.message}`];
  });
}

/** `file:line:column: message`, or any line that speaks of an error. */
function readTextErrors(output: string): CheckerError[] {
  return output.split('\n').flatMap((line) => {
    const placed = /^(\S[^:]*):(\d+):(?:\d+:)?\s+(.+)$/.exec(line);
    if (placed) return [{ file: placed[1]!, line: Number(placed[2]), message: placed[3]! }];
    return /error\b/i.test(line) ? [{ file: '', message: line.trim() }] : [];
  });
}

function readRuffErrors(output: string): CheckerError[] {
  const found = parseJson(output.slice(Math.max(0, output.indexOf('[')))) as
    | Array<{ filename: string; location?: { row?: number }; code?: string; message: string }>
    | undefined;
  return (found ?? []).map(({ filename, location, code, message }) => ({
    file: filename,
    line: location?.row,
    message: [code, message].filter(Boolean).join(' '),
  }));
}

function readCargoErrors(output: string): CheckerError[] {
  return output.split('\n').flatMap((line) => {
    if (!line.startsWith('{')) return [];
    const row = parseJson(line) as
      | {
          reason?: string;
          message?: {
            level: string;
            message: string;
            code?: { code: string } | null;
            spans: Array<{ is_primary: boolean; file_name: string; line_start: number }>;
          };
        }
      | undefined;
    if (row?.reason !== 'compiler-message' || row.message?.level !== 'error') return [];
    const { code, message, spans } = row.message;
    const place = spans.find((span) => span.is_primary);
    return [
      {
        file: place?.file_name ?? '',
        line: place?.line_start,
        message: [code?.code, message].filter(Boolean).join(' '),
      },
    ];
  });
}

function readKondoErrors(output: string): CheckerError[] {
  const report = parseJson(output.slice(Math.max(0, output.indexOf('{')))) as
    | { findings?: Array<{ level: string; filename: string; row?: number; type?: string; message: string }> }
    | undefined;
  return (report?.findings ?? [])
    .filter(({ level }) => level === 'error')
    .map(({ filename, row, type, message }) => ({
      file: filename,
      line: row,
      message: [type, message].filter(Boolean).join(' '),
    }));
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
