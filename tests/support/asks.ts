import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import fc from 'fast-check';
import type { CommandDescriptor } from '../../src/runtime/command-kit/command-descriptor-types.js';
import { commandDescriptors } from '../../src/runtime/commands/command-descriptors.js';
import type { TestProject } from './project.js';

/** One use of the command line, before it is known which project it is about. */
export interface Ask {
  command: CommandDescriptor;
  words: Word[];
  flags: { at: number; value: Word }[];
}

interface Word {
  kind: 'file' | 'name' | 'place' | 'range' | 'folder' | 'number' | 'junk';
  at: number;
  line: number;
}

/** Commands that write to the project or to the home folder, or install something. */
const WRITERS = new Set(['setup', 'setup-agent', 'init', 'install-skills', 'uninstall', 'suppress', 'reindex']);

export const readers = commandDescriptors.filter(({ id, group }) => group !== undefined && !WRITERS.has(id));

const JUNK = [
  '',
  ' ',
  '.',
  '/',
  '..',
  '../..',
  '../../etc/passwd',
  '/etc/passwd:1-3',
  'no/such/file.ts',
  'src/no-such.ts:3',
  'src/main.ts:0',
  'src/main.ts:99999',
  'src/main.ts:9-3',
  'src/main.ts:1-99999999999999999999',
  'nosuchname',
  'constructor',
  '__proto__',
  'toString',
  "'; DROP TABLE documents; --",
  '%',
  '_',
  '*',
  '[',
  '\\',
  'a\nb',
  '\u001b[31mred',
  'ä½ 🙂',
  'x'.repeat(3_000),
  ':',
  '::',
  '/:',
  'npm npm . . `',
  'HEAD',
  'HEAD~1',
  'nosuchref',
  'exported',
  'all',
  '0',
  '-1',
  '1e3',
  '0.5',
];

const words: fc.Arbitrary<Word> = fc.record({
  kind: fc.constantFrom('file', 'file', 'name', 'name', 'name', 'place', 'range', 'folder', 'number', 'junk'),
  at: fc.nat(9_999),
  line: fc.nat(60),
});

export const asks: fc.Arbitrary<Ask> = fc.record({
  command: fc.constantFrom(...readers),
  words: fc.array(words, { maxLength: 3 }),
  flags: fc.array(fc.record({ at: fc.nat(99), value: words }), { maxLength: 3 }),
});

/** What to type, about this project. */
export function typed({ command, words: given, flags }: Ask, project: TestProject): string[] {
  const files = Object.keys(project.files());
  const names = Object.values(project.files()).flatMap((text) => text.match(/[A-Za-z_$][\w$]*/g) ?? []);
  const spelled = ({ kind, at, line }: Word): string => {
    const file = files[at % files.length]!;
    if (kind === 'file') return file;
    if (kind === 'name') return names[at % names.length]!;
    if (kind === 'place') return `${file}:${line}`;
    if (kind === 'range') return `${file}:${line}-${line + (at % 9)}`;
    if (kind === 'folder') return file.split('/').slice(0, -1).join('/') || 'src';
    return kind === 'number' ? String(line) : JUNK[at % JUNK.length]!;
  };
  const wanted = command.command.split(' ').slice(1);
  const amount = Math.max(wanted.filter((one) => one.startsWith('<')).length, Math.min(given.length, wanted.length));
  const args = Array.from({ length: amount }, (_, at) => spelled(given[at] ?? { kind: 'name', at: 0, line: 1 }));
  const options = command.options ?? [];
  const chosen = flags.flatMap(({ at, value }) => {
    if (options.length === 0) return [];
    const [flag, takes] = options[at % options.length]!.flags.split(', ').at(-1)!.split(' ');
    return takes ? [`${flag}=${spelled(value)}`] : [flag!];
  });
  return [command.id, ...chosen, '--', ...args];
}

/** A fingerprint of every file below a folder, but for what Git keeps. */
export function fingerprint(folder: string): Record<string, string> {
  const found: Record<string, string> = {};
  for (const entry of readdirSync(folder, { recursive: true, withFileTypes: true })) {
    const path = join(entry.parentPath, entry.name);
    const name = relative(folder, path).replaceAll('\\', '/');
    if (!entry.isFile() || name.startsWith('.git/')) continue;
    found[name] = createHash('sha1').update(readFileSync(path)).digest('hex');
  }
  return found;
}
