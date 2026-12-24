import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { format } from 'prettier';
import ts from 'typescript';
import { describe, expect, test } from 'vitest';
import { renderCommandReferenceMarkdown } from '../../src/runtime/command-kit/command-docs.js';
import { JSON_FILE_OPTION } from '../../src/runtime/command-kit/command-spec-builders.js';
import { commandDescriptors } from '../../src/runtime/commands/command-descriptors.js';
import { BUILTIN_SKILLS } from '../../src/runtime/setup/setup.js';
import { runCli } from '../support/cli.js';
import { withProject } from '../support/project.js';

const ROOT = join(import.meta.dirname, '../..');
const read = (path: string): string => readFileSync(join(ROOT, path), 'utf8');
const markdownIn = (folder: string, recursive = false): string[] =>
  readdirSync(join(ROOT, folder), { recursive, encoding: 'utf8' })
    .filter((path) => path.endsWith('.md'))
    .map((path) => join(folder, path).replaceAll('\\', '/'));

/** What people read today. The folders in `docs/` keep records of earlier work. */
const PAGES = ['README.md', 'AGENTS.md', ...markdownIn('docs'), ...markdownIn('skills', true)];
const COMMANDS = new Map(commandDescriptors.filter(({ group }) => group).map((command) => [command.id, command]));

const flagsOf = (id: string): Set<string> =>
  new Set([
    ...[...(COMMANDS.get(id)?.options ?? []), JSON_FILE_OPTION].flatMap(
      ({ flags }) => flags.match(/--?[a-z][a-z-]*/g)!,
    ),
    '--help',
  ]);

/** Fenced blocks and code between backticks, and the text without either. */
function parts(page: string): { blocks: { language: string; code: string }[]; spans: string[]; prose: string } {
  const blocks: { language: string; code: string }[] = [];
  const spans: string[] = [];
  const prose = read(page)
    .replace(/^ *```(\S*)\n([\s\S]*?)^ *```/gm, (_, language: string, code: string) => {
      blocks.push({ language, code });
      return '';
    })
    .replace(/`([^`\n]+)`/g, (_, code: string) => {
      spans.push(code);
      return '`code`';
    });
  return { blocks, spans, prose };
}

const anchorsOf = (page: string): Set<string> =>
  new Set(
    [...read(page).matchAll(/^#+ (.*)$/gm)].map(([, title]) =>
      title!
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\s_-]/gu, '')
        .trim()
        .replace(/\s/g, '-'),
    ),
  );

describe.each(PAGES)('%s', (page) => {
  const { blocks, spans, prose } = parts(page);

  test('names only commands and options that exist', () => {
    const shell = blocks.filter(({ language }) => ['bash', 'console', 'sh'].includes(language));
    const lines = [
      ...shell.flatMap(({ code }) => code.split('\n')),
      ...spans.map((span) => span.replaceAll('\\|', '|')),
    ];
    const wrong = lines.flatMap((line) =>
      [...line.matchAll(/(?:^|[\s(])scip-query ([a-z][a-z-]*)([^|&;]*)/g)].flatMap(([, id, rest]) =>
        COMMANDS.has(id!)
          ? (rest!.match(/(?<=\s)--?[a-z][a-z-]*/g) ?? [])
              .filter((flag) => !flagsOf(id!).has(flag))
              .map((flag) => `${id} ${flag}`)
          : [id!],
      ),
    );
    const every = new Set([...COMMANDS.keys()].flatMap((id) => [...flagsOf(id)]));
    const lone = spans.filter((span) => span.startsWith('--')).map((span) => span.split(/[ =]/)[0]!);
    expect([...wrong, ...lone.filter((flag) => !every.has(flag))]).toEqual([]);
  });

  test('links to what exists', () => {
    const targets = [...prose.matchAll(/\]\(([^)\s]+)\)/g)].map(([, target]) => target!);
    const missing = targets
      .filter((target) => !/^[a-z]+:/.test(target))
      .filter((target) => {
        const [path, anchor] = target.split('#');
        const file = path ? join(dirname(page), path) : page;
        return !existsSync(join(ROOT, file)) || (anchor !== undefined && !anchorsOf(file).has(anchor));
      });
    expect(missing).toEqual([]);
  });

  const configs = blocks
    .filter(({ language, code }) => language === 'json' && code.includes('"schemaVersion"'))
    .map(({ code }) => code)
    .filter((code) => !('kind' in (JSON.parse(code) as object)));

  test.runIf(configs.length > 0)('shows configurations that are valid', async () => {
    await withProject({ 'src/a.ts': '' }, async (_, project) => {
      for (const config of configs) {
        project.write({ '.scipquery.json': config });
        const { out } = await runCli(project, ['doctor', '--json', '--result-only']);
        const { problems } = JSON.parse(out) as { problems: { level: string }[] };
        // The files that a configuration names do not exist here.
        expect({ config, wrong: problems.filter(({ level }) => level === 'error') }).toEqual({ config, wrong: [] });
      }
    });
  });
});

test('the command reference says what the commands say', async () => {
  const written = await format(renderCommandReferenceMarkdown(commandDescriptors), { parser: 'markdown' });
  expect(read('docs/COMMAND_REFERENCE.md'), 'run `npm run docs:commands`').toBe(written);
});

test('every command that people see prints JSON, as the reference says', () => {
  const without = [...COMMANDS.values()].filter(({ options }) => !options?.some(({ flags }) => flags === '--json'));
  expect(without.map(({ id }) => id)).toEqual([]);
});

test('the readme counts the commands', () => {
  expect(read('README.md')).toContain(`There are [${COMMANDS.size} commands](docs/COMMAND_REFERENCE.md)`);
});

test('the configuration page lists every environment variable, and no other', () => {
  const sources = readdirSync(join(ROOT, 'src'), { recursive: true, encoding: 'utf8' }).filter((path) =>
    path.endsWith('.ts'),
  );
  const used = sources.flatMap((path) => [
    ...read(join('src', path)).matchAll(
      /env(?:\.|\[['"])(SCIP_QUERY_[A-Z_]+)|EnvironmentValue\(['"](SCIP_QUERY_[A-Z_]+)/g,
    ),
  ]);
  const documented = [...read('docs/CONFIGURATION.md').matchAll(/^\| `(SCIP_QUERY_[A-Z_]+)/gm)].map(
    ([, name]) => name!,
  );
  expect(documented.sort()).toEqual([...new Set(used.map(([, name, other]) => (name ?? other)!))].sort());
});

test('the examples for programs have no type errors', () => {
  const examples = new Map(
    ['README.md', 'docs/API.md'].flatMap((page) =>
      parts(page)
        .blocks.filter(({ language }) => language === 'ts')
        .map(({ code }, number) => [join(ROOT, 'tests/docs', `${page.replace(/\W/g, '-')}-${number}.ts`), code]),
    ),
  );
  expect(examples.size).toBeGreaterThan(0);
  const { config } = ts.readConfigFile(join(ROOT, 'tsconfig.json'), ts.sys.readFile);
  const { options } = ts.parseJsonConfigFileContent(config, ts.sys, ROOT);
  const entry = (path: string): string[] => [join(ROOT, 'src', path)];
  Object.assign(options, {
    noEmit: true,
    incremental: false,
    tsBuildInfoFile: undefined,
    rootDir: ROOT,
    paths: {
      'scip-query': entry('index.ts'),
      'scip-query/queries': entry('queries/index.ts'),
      'scip-query/reindex': entry('reindex/index.ts'),
      'scip-query/runtime': entry('runtime/index.ts'),
    },
  });
  const host = ts.createCompilerHost(options);
  const { getSourceFile, fileExists, readFile } = host;
  host.fileExists = (path) => examples.has(join(path)) || fileExists(path);
  host.readFile = (path) => examples.get(join(path)) ?? readFile(path);
  host.getSourceFile = (path, version, ...rest) =>
    examples.has(join(path))
      ? ts.createSourceFile(path, examples.get(join(path))!, version, true)
      : getSourceFile(path, version, ...rest);
  const program = ts.createProgram([...examples.keys()], options, host);
  const errors = [...examples.keys()].flatMap((path) => ts.getPreEmitDiagnostics(program, program.getSourceFile(path)));
  expect(errors.map(({ messageText }) => ts.flattenDiagnosticMessageText(messageText, '\n'))).toEqual([]);
});

test('the JSON page names the fields that results have', async () => {
  const rows = [...read('docs/CLI_JSON_OUTPUT.md').matchAll(/^\| `([a-z]+)((?: <\w+>)*)` +\| (.*) \|$/gm)]
    .filter(([, id]) => COMMANDS.has(id!))
    .map(([, id, parameters, text]) => ({
      id: id!,
      parameters: parameters!.match(/\w+/g) ?? [],
      fields: topFields(text!.replaceAll('`', '')),
    }));
  const answering = [...COMMANDS.keys()].filter((id) => !['setup', 'suppress', 'uninstall'].includes(id));
  expect([...new Set(rows.map(({ id }) => id))].sort()).toEqual(answering.sort());
  const files = {
    '.scipquery.json': '{"schemaVersion":2,"architecture":{"boundaries":[{"name":"all","paths":["src"]}]}}',
    'src/a.ts': "import { twice } from './b.js';\nexport const four = (): number => twice(2);\nconsole.log(four());\n",
    'src/b.ts': 'export function twice(n: number): number {\n  return n * 2;\n}\n',
  };
  await withProject(files, async (_, project) => {
    const example: Record<string, string> = { file: 'src/b.ts', from: 'four', to: 'twice' };
    project.commitAll();
    for (const { id, parameters, fields } of rows) {
      const required = parameters.length === 0 && /</.test(COMMANDS.get(id)!.command) ? ['twice'] : [];
      const args = [id, ...parameters.map((name) => example[name]!), ...required];
      const { out, err } = await runCli(project, [...args, '--json', '--result-only']);
      const result = JSON.parse(out || JSON.stringify(err)) as object;
      const row = Array.isArray(result) ? (result[0] as object | undefined) : result;
      if (row) expect(Object.keys(row), args.join(' ')).toEqual(expect.arrayContaining(fields));
    }
  });
});

/** `{ a, b: [{ c }] }` has the fields `a` and `b`. */
function topFields(text: string): string[] {
  let shape = text.slice(text.indexOf('{') + 1);
  for (let depth = 1, at = 0; at < shape.length; at++) {
    if (shape[at] === '{') depth++;
    if (shape[at] === '}' && --depth === 0) shape = shape.slice(0, at);
  }
  for (let before = ''; before !== shape; ) {
    before = shape;
    shape = shape.replace(/\{[^{}]*\}/g, '');
  }
  return shape.split(',').map((field) => field.split(':')[0]!.trim());
}

test.each(BUILTIN_SKILLS)('the skill %s says how to start it', (skill) => {
  expect(read(`skills/${skill}/agents/openai.yaml`)).toMatch(/\bdefault_prompt\s*:/);
  expect(read(`skills/${skill}/SKILL.md`)).toMatch(new RegExp(`^---\\nname: ${skill}\\ndescription: \\S`));
});

test('there is no skill that nothing installs', () => {
  const folders = markdownIn('skills', true).map((path) => relative('skills', path).split(/[/\\]/)[0]!);
  expect([...new Set(folders)].sort()).toEqual([...BUILTIN_SKILLS].sort());
});
