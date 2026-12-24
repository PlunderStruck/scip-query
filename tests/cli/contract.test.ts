import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import fc from 'fast-check';
import { expect, test } from 'vitest';
import type { CliJsonResult } from '../../src/runtime/command-kit/json-output.js';
import { commandDescriptors } from '../../src/runtime/commands/command-descriptors.js';
import { readAnswer } from '../support/answers.js';
import { asks, fingerprint, typed } from '../support/asks.js';
import { type Outcome, runCli } from '../support/cli.js';
import { edited, edits } from '../support/edits.js';
import { javascriptPrograms } from '../support/javascript.js';
import { programs } from '../support/program.js';
import { type Files, TestProject } from '../support/project.js';
import { typedPrograms } from '../support/typed-program.js';

/** These print source, in which anything can stand, also what looks like a place. */
const PRINT_SOURCE = new Set(['code', 'trace', 'similar', 'map', 'dead']);
/** This prints lines of source, each at its place. */
const PRINT_LINES = new Set([...PRINT_SOURCE, 'refs']);

/** What nobody should ever see, whatever they typed. */
function expectSane(argv: readonly string[], { code, signal, out, err }: Outcome): void {
  const said = `${argv.join(' ')}\n${out}\n${err}`;
  expect(signal, said).toBeNull();
  expect([0, 1], said).toContain(code);
  expect(err, said).not.toMatch(/^\s+at .+[:(]\d+|(?:Type|Reference|Syntax|Range)Error|SQLITE_|is not a function/m);
  if (code === 1) expect(`${out}${err}`.trim(), said).not.toBe('');
  if (!PRINT_LINES.has(argv[0]!) && !argv.some((word) => word.endsWith('undefined')))
    expect(out, said).not.toMatch(/\bundefined\b|\[object Object\]|\bNaN\b/);
}

type Place = readonly [file: string, line: number];

const placesInText = (text: string, files: Files): Place[] =>
  readAnswer(text, new Set(Object.keys(files))).flatMap(({ file, line }): Place[] =>
    file !== undefined && line !== undefined ? [[file, line]] : [],
  );

/** Every line in a JSON result that belongs to a file named beside it. */
function placesInJson(value: unknown, inherited?: string): Place[] {
  if (Array.isArray(value)) return value.flatMap((one) => placesInJson(one, inherited));
  if (value === null || typeof value !== 'object') return [];
  const record = value as Record<string, unknown>;
  const file = [record['file'], record['relativePath'], record['from'], inherited].find(
    (name): name is string => typeof name === 'string',
  );
  const own = ['line', 'startLine', 'endLine'].map((key) => record[key]);
  return [
    ...own.flatMap((line): Place[] => (file !== undefined && typeof line === 'number' ? [[file, line]] : [])),
    ...Object.entries(record).flatMap(([key, inner]) => placesInJson(inner, key === 'children' ? file : undefined)),
  ];
}

/** A place in an answer has to exist, in the project as it is or, for some, as it was. */
function expectRealPlaces(versions: readonly Files[], argv: readonly string[], places: readonly Place[]): void {
  for (const [file, line] of places) {
    const lines = Math.max(...versions.map((files) => files[file]?.split('\n').length ?? 0));
    if (lines === 0 || (argv.at(-1) ?? '').includes(file)) continue;
    expect(line, `${argv.join(' ')}: ${file}:${line}`).toBeGreaterThanOrEqual(1);
    expect(line, `${argv.join(' ')}: ${file}:${line}`).toBeLessThanOrEqual(lines);
  }
}

test('whatever is typed, a command answers or says what is wrong, and leaves the project alone', async () => {
  const questions = fc.array(asks, { minLength: 6, maxLength: 14, size: 'max' });
  await fc.assert(
    fc.asyncProperty(
      fc.oneof(typedPrograms, javascriptPrograms),
      programs,
      edits,
      questions,
      async (first, second, edit, asked) => {
        const project = new TestProject({ ...first.files, ...second.files });
        try {
          project.commitAll();
          const original = project.files();
          project.become(edited(original, edit, { original, spare: second.files }));
          const now = project.files();
          const before = fingerprint(project.root);
          expect((await runCli(project, ['map'])).code).toBe(0);
          const answers = await Promise.allSettled(
            asked.map(async (ask) => {
              const argv = typed(ask, project);
              // Of what a change fixed or removed, a review says where it was.
              const versions = argv[0] === 'review' ? [now, original] : [now];
              const outcome = await runCli(project, argv);
              expectSane(argv, outcome);
              const jsonFlag = argv.some((word) => /^--(?:json|result-only)$/.test(word));
              if (!jsonFlag) {
                if (PRINT_SOURCE.has(argv[0]!)) return;
                const places = placesInText(outcome.out, { ...original, ...now });
                expectRealPlaces(versions, argv, places);
                if (outcome.code !== 0 || places.length === 0) return;
                // The JSON leaves nothing out that the text has.
                const { out } = await runCli(project, [argv[0]!, '--json', ...argv.slice(1)]);
                const known = new Set(placesInJson(JSON.parse(out)).map(String));
                for (const place of places) if (place[0] in now) expect(known, argv.join(' ')).toContain(String(place));
              } else if (outcome.out !== '') {
                const json: unknown = JSON.parse(outcome.out);
                expect(outcome.out.trimEnd()).not.toContain('\n');
                if (!argv.includes('--result-only')) {
                  expect(json).toMatchObject({ kind: 'scip-query-result', schemaVersion: 2, command: argv[0] });
                  expect((json as CliJsonResult).args).toEqual(argv.slice(argv.indexOf('--') + 1));
                }
                expectRealPlaces(versions, argv, placesInJson(json));
              }
            }),
          );
          for (const answer of answers) if (answer.status === 'rejected') throw answer.reason;
          expect(fingerprint(project.root)).toEqual(before);
        } finally {
          await project.delete();
        }
      },
    ),
  );
});

test('every command explains itself', async () => {
  const project = new TestProject({});
  try {
    const whole = await runCli(project, ['--help']);
    expectSane(['--help'], whole);
    await Promise.all(
      commandDescriptors.map(async ({ id, command, group, description, options = [], examples = [] }) => {
        const help = await runCli(project, [id, '--help']);
        expectSane([id, '--help'], help);
        expect(help.code).toBe(0);
        const words = help.out.replace(/\s+/g, ' ');
        for (const part of [id, description, ...options.map(({ flags }) => flags), ...examples])
          expect(words).toContain(part.replace(/\s+/g, ' '));
        if (group !== undefined) expect(whole.out).toContain(`${command}  `.trimEnd());
        else expect(whole.out).not.toContain(id);
        // What the examples show has to be possible.
        for (const example of examples)
          for (const [, flag] of example.matchAll(/ (--[a-z-]+)/g))
            expect(
              options.some(({ flags }) => flags.includes(flag!)),
              example,
            ).toBe(true);
      }),
    );
    for (const wrong of [['nosuchcommand'], ['refs'], ['refs', 'a', '--nosuchflag'], ['trace', 'a', '--depth', 'x']]) {
      const outcome = await runCli(project, wrong);
      expectSane(wrong, outcome);
      expect(outcome.code).toBe(1);
      expect(outcome.err).toContain('error:');
    }
  } finally {
    await project.delete();
  }
});

test('JSON written to a file is the JSON that would be printed', async () => {
  const project = new TestProject({
    'src/a.ts': 'export const one = () => 1;\n',
    'src/b.ts': "import { one } from './a.js';\nexport const two = () => one() + one();\n",
  });
  try {
    mkdirSync(join(project.home, 'out'));
    for (const argv of [['refs', 'one'], ['trace', 'one'], ['map']]) {
      const printed = await runCli(project, [...argv, '--json']);
      const path = join(project.home, 'out/deep/er', `${argv[0]}.json`);
      const written = await runCli(project, ['--json-output', path, ...argv]);
      expect(written.out).toContain(path);
      expect(readFileSync(path, 'utf8')).toBe(printed.out);
      const { result } = JSON.parse(printed.out) as CliJsonResult;
      const { out } = await runCli(project, [...argv, '--result-only']);
      expect(JSON.parse(out)).toEqual(result);
    }
    const refused = await runCli(project, ['--json-output', join(project.home, 'x.json'), 'hook-architecture-stop']);
    expect(refused).toMatchObject({ code: 1, err: 'error: hook-architecture-stop has no JSON output.\n' });
  } finally {
    await project.delete();
  }
});
