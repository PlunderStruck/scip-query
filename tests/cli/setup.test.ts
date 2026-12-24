import { execFileSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import fc from 'fast-check';
import { expect, test } from 'vitest';
import { evaluateSetupAgentResult, setupAgent } from '../../src/runtime/setup/agent-setup.js';
import { BUILTIN_SKILLS } from '../../src/runtime/setup/setup.js';
import { runUninstall } from '../../src/runtime/setup/uninstall.js';
import { RUNS } from '../support/check-programs.js';
import { fingerprint } from '../support/asks.js';
import { runCli } from '../support/cli.js';
import { TestProject } from '../support/project.js';

/** What people keep in such a file, and what a careless replacement would trip over. */
const LINES = [
  '',
  '',
  '# Rules',
  'Use tabs.',
  '  indented',
  'costs $1, $& or $$',
  '@AGENTS.md',
  '<!-- a note -->',
  '\t',
];

const texts = fc
  .record({
    lines: fc.array(fc.constantFrom(...LINES), { maxLength: 8 }),
    newline: fc.constantFrom('\n', '\n', '\r\n'),
    last: fc.constantFrom('', '\n', '\n', '\n\n\n'),
  })
  .map(({ lines, newline, last }) => lines.join(newline) + last.replaceAll('\n', newline));

const hook = (command: string) => ({ type: 'command', command });
const groups = fc.array(
  fc.constantFrom<unknown>(
    { hooks: [hook('npm run lint')] },
    { matcher: 'Edit', hooks: [hook('echo a'), hook('echo b')] },
    { hooks: [] },
    { matcher: 'x' },
    null,
    'broken',
  ),
  { maxLength: 3 },
);
const settings = fc
  .record({
    value: fc.record(
      {
        permissions: fc.constant({ allow: ['Bash(ls:*)'] }),
        hooks: fc.oneof(fc.constant({}), fc.record({ Stop: groups, PreToolUse: groups }, { requiredKeys: [] })),
      },
      { requiredKeys: [] },
    ),
    indent: fc.constantFrom(2, 4, '\t', undefined),
  })
  .map(({ value, indent }) => JSON.stringify(value, null, indent) + (indent ? '\n' : ''));

const maybe = <T>(some: fc.Arbitrary<T>): fc.Arbitrary<T | undefined> => fc.option(some, { nil: undefined });

const projects = fc.record({
  agents: maybe(texts),
  claude: maybe(texts),
  link: fc.constantFrom('none', 'none', 'CLAUDE.md', 'AGENTS.md'),
  claudeSettings: maybe(fc.oneof({ weight: 5, arbitrary: settings }, fc.constantFrom('', '{broken', '[]'))),
  codexHooks: maybe(settings),
  excludes: maybe(texts),
  git: fc.constantFrom('none', 'repository', 'folder of a repository', 'worktree'),
  tracked: fc.boolean(),
  later: fc.record({ before: texts, after: texts }),
});

const CLAUDE_SETTINGS = '.claude/settings.local.json';
const CODEX_HOOKS = '.codex/hooks.json';
const withoutLastLineBreaks = (text = ''): string => text.replace(/(?:\r?\n)+$/, '');

/** What the settings say. Nothing tells an empty list from one that is not there. */
const said = (text: string | undefined): unknown => {
  try {
    const { hooks, ...rest } = JSON.parse(text ?? '{}') as { hooks?: { Stop?: unknown[] } };
    const { Stop, ...others } = hooks ?? {};
    return { ...rest, hooks: Stop?.length ? { ...others, Stop } : others };
  } catch {
    return text;
  }
};

test('setup-agent and uninstall leave everything that is not theirs as it was', async () => {
  await fc.assert(
    fc.asyncProperty(projects, async (given) => {
      const folder = mkdtempSync(join(tmpdir(), 'scip-query-test-'));
      const git = (...args: string[]): string =>
        execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], {
          cwd: folder,
          encoding: 'utf8',
          stdio: 'pipe',
        });
      try {
        let root = join(folder, 'project');
        mkdirSync(root);
        if (given.git !== 'none') git('init', '-q', given.git === 'repository' ? root : folder);
        if (given.git === 'worktree') {
          git('commit', '-qm', 'start', '--allow-empty');
          rmSync(root, { recursive: true });
          git('worktree', 'add', '-q', root);
        }
        root = given.git === 'folder of a repository' ? join(root, 'deep') : root;
        const at = (name: string): string => join(root, name);
        const inRoot = (...args: string[]): string => git('-C', root, ...args);
        const read = (name: string): string | undefined =>
          existsSync(at(name)) ? readFileSync(at(name), 'utf8') : undefined;
        const write = (name: string, text: string | undefined): void => {
          if (text === undefined) return;
          mkdirSync(dirname(at(name)), { recursive: true });
          writeFileSync(at(name), text);
        };
        mkdirSync(root, { recursive: true });
        const linked = given.link !== 'none';
        const instructions = { 'AGENTS.md': given.agents, 'CLAUDE.md': given.claude };
        const kept = given.link === 'AGENTS.md' ? 'CLAUDE.md' : 'AGENTS.md';
        if (linked) {
          write(kept, given.agents ?? '');
          symlinkSync(kept, at(given.link));
        } else for (const [name, text] of Object.entries(instructions)) write(name, text);
        const hooks = { [CLAUDE_SETTINGS]: given.claudeSettings, [CODEX_HOOKS]: given.codexHooks };
        for (const [name, text] of Object.entries(hooks)) write(name, text);
        const excludePlace =
          given.git === 'none'
            ? undefined
            : inRoot('rev-parse', '--path-format=absolute', '--git-path', 'info/exclude').trim();
        if (excludePlace && given.excludes !== undefined) {
          mkdirSync(dirname(excludePlace), { recursive: true });
          writeFileSync(excludePlace, given.excludes);
        }
        const readExcludes = (): string | undefined =>
          excludePlace && existsSync(excludePlace) ? readFileSync(excludePlace, 'utf8') : undefined;
        const excludesBefore = readExcludes();
        const tracked = given.tracked && given.git !== 'none' && given.codexHooks !== undefined;
        if (tracked) inRoot('add', '-f', CODEX_HOOKS);

        const architectureHook = { inspectReadiness: () => Promise.resolve({ state: 'ready' } as const) };
        const state = (): unknown => [
          ...['AGENTS.md', 'CLAUDE.md', CLAUDE_SETTINGS, CODEX_HOOKS].map(read),
          readExcludes(),
        ];

        const first = await setupAgent(root, { architectureHook });
        const afterFirst = state();
        const second = await setupAgent(root, { architectureHook });
        expect(second.written).toEqual([]);
        expect(second.skipped).toEqual(first.skipped);
        expect(state()).toEqual(afterFirst);

        // What was not theirs is still there, and an agent finds the instructions once.
        const agents = read('AGENTS.md')!;
        const [before, after] = [
          agents.split('<!-- scip-query:agent-setup:begin')[0]!,
          agents.split('agent-setup:end -->')[1]!,
        ];
        expect(before.startsWith(withoutLastLineBreaks(given.agents))).toBe(true);
        expect(after.trim()).toBe('');
        expect(agents.split('## scip-query')).toHaveLength(2);
        expect(agents.includes('\r\n')).toBe((given.agents ?? '').includes('\r\n'));
        if (agents.includes('\r\n')) expect(agents).not.toMatch(/[^\r]\n/);
        expect(read('CLAUDE.md')).toContain(linked ? '## scip-query' : '@AGENTS.md');
        if (linked) expect(lstatSync(at(given.link)).isSymbolicLink()).toBe(true);
        const broken = given.claudeSettings !== undefined && !/^\{(?!broken)/.test(given.claudeSettings);
        expect(evaluateSetupAgentResult(first).verdict).toBe(broken || tracked ? 'partial' : 'ready');
        for (const name of [CLAUDE_SETTINGS, CODEX_HOOKS]) {
          if (name === CLAUDE_SETTINGS ? broken : tracked) expect(read(name)).toBe(hooks[name]);
          else expect(read(name)!.split('scip-query hook-architecture-stop')).toHaveLength(2);
        }
        if (given.git !== 'none')
          expect(inRoot('status', '--porcelain', '-uall', '.')).not.toMatch(/\?\? .*(?:settings\.local|hooks)\.json/);

        // Somebody writes on both sides of it.
        const extended = given.later.before + agents + given.later.after;
        writeFileSync(at('AGENTS.md'), extended);

        const asked = { projectRoot: root, project: true, homeDir: folder };
        const beforeDryRun = state();
        const dry = runUninstall({ ...asked, dryRun: true });
        expect(state()).toEqual(beforeDryRun);
        const real = runUninstall(asked);
        expect(dry.project!.agentSetup.removed).toEqual(real.project!.agentSetup.removed);
        expect(runUninstall(asked).project!.agentSetup.removed).toEqual([]);

        const [left, right] = [given.later.before + before, after + given.later.after];
        const rest = read('AGENTS.md') ?? '';
        expect(rest).not.toContain('scip-query:');
        expect(rest.split(/\r?\n/).filter((line) => line.trim())).toEqual(
          (left + right).split(/\r?\n/).filter((line) => line.trim()),
        );
        if ((left + right).trim()) expect(rest.startsWith(withoutLastLineBreaks(left))).toBe(true);
        if (right.trim()) expect(rest.endsWith(right.replace(/^(?:\r?\n)+/, ''))).toBe(true);
        if (!linked)
          expect(withoutLastLineBreaks(read('CLAUDE.md'))).toBe(
            withoutLastLineBreaks(given.claude?.trim() ? given.claude : ''),
          );
        for (const name of [CLAUDE_SETTINGS, CODEX_HOOKS]) expect(said(read(name))).toEqual(said(hooks[name]));
        expect(withoutLastLineBreaks(readExcludes())).toBe(withoutLastLineBreaks(excludesBefore));
      } finally {
        rmSync(folder, { recursive: true, force: true });
      }
    }),
    { numRuns: RUNS },
  );
});

const AGENTS = ['.claude', '.codex', '.agents'] as const;
const SKILLS = join(import.meta.dirname, '../../skills');

/** What can stand where a skill goes. A link into a scip-query that is gone is left over from it. */
const OCCUPANTS = ['nothing', 'nothing', 'folder', 'link', 'dangling link', 'leftover', 'ours'] as const;
const homes = fc.record(
  Object.fromEntries(
    AGENTS.map((agent) => [
      agent,
      maybe(
        fc.dictionary(fc.constantFrom(...BUILTIN_SKILLS, 'their-skill', 'scip-retired'), fc.constantFrom(...OCCUPANTS)),
      ),
    ]),
  ) as Record<(typeof AGENTS)[number], fc.Arbitrary<Record<string, (typeof OCCUPANTS)[number]> | undefined>>,
);

test('install-skills and uninstall touch no skill of anybody else', async () => {
  await fc.assert(
    fc.asyncProperty(homes, async (given) => {
      const folder = mkdtempSync(join(tmpdir(), 'scip-query-test-'));
      try {
        const project = { root: join(folder, 'project'), cache: join(folder, 'cache'), home: join(folder, 'home') };
        const theirs = join(folder, 'their-skills');
        for (const path of [project.root, project.home, theirs]) mkdirSync(path);
        const targets = {
          link: theirs,
          'dangling link': join(folder, 'gone'),
          leftover: join(folder, 'old/node_modules/scip-query/skills/x'),
        };
        for (const agent of AGENTS) {
          if (given[agent] === undefined) continue;
          const skills = join(project.home, agent, 'skills');
          mkdirSync(skills, { recursive: true });
          for (const [name, occupant] of Object.entries(given[agent])) {
            if (occupant === 'folder') {
              mkdirSync(join(skills, name));
              writeFileSync(join(skills, name, 'SKILL.md'), 'mine');
            } else if (occupant === 'ours') {
              if (BUILTIN_SKILLS.some((skill) => skill === name)) symlinkSync(join(SKILLS, name), join(skills, name));
            } else if (occupant !== 'nothing') symlinkSync(targets[occupant], join(skills, name));
          }
        }
        /** Every skill by agent and name: where its link goes, or that it is a folder. */
        const present = (): Record<string, string> =>
          Object.fromEntries(
            AGENTS.filter((agent) => existsSync(join(project.home, agent, 'skills'))).flatMap((agent) =>
              readdirSync(join(project.home, agent, 'skills')).map((name) => {
                const path = join(project.home, agent, 'skills', name);
                return [`${agent}/${name}`, lstatSync(path).isSymbolicLink() ? readlinkSync(path) : 'folder'] as const;
              }),
            ),
          );
        const others = Object.fromEntries(
          Object.entries(present()).filter(([, to]) => !to.startsWith(SKILLS) && to !== targets.leftover),
        );
        const expected = {
          ...Object.fromEntries(
            AGENTS.filter((agent) => given[agent] !== undefined).flatMap((agent) =>
              BUILTIN_SKILLS.map((skill) => [`${agent}/${skill}`, join(SKILLS, skill)] as const),
            ),
          ),
          ...others,
        };
        const anywhere = AGENTS.some((agent) => given[agent] !== undefined);
        expect((await runCli(project, ['install-skills'])).code).toBe(anywhere ? 0 : 1);
        expect(present()).toEqual(expected);
        const again = await runCli(project, ['install-skills']);
        expect(again.out).not.toMatch(/done:|prune:/);
        expect(present()).toEqual(expected);
        expect((await runCli(project, ['uninstall', '--dry-run'])).code).toBe(0);
        expect(present()).toEqual(expected);
        expect((await runCli(project, ['uninstall', '--global'])).code).toBe(0);
        expect(present()).toEqual(others);
      } finally {
        rmSync(folder, { recursive: true, force: true });
      }
    }),
    { numRuns: Math.ceil(RUNS / 4) },
  );
});

const LAYERS = {
  'src/low/base.ts': 'export const base = 1;\n',
  'src/high/use.ts': "import { base } from '../low/base.js';\nexport const used = base + 1;\nused;\n",
  '.scipquery.json': JSON.stringify({
    architecture: {
      boundaries: [
        { name: 'low', paths: ['src/low'] },
        { name: 'high', paths: ['src/high'] },
      ],
      allowedDependencies: { low: [], high: ['low'] },
    },
  }),
};
const UPWARDS = "import { used } from '../high/use.js';\nexport const base = 1;\nused;\n";

test('setup prepares a project once, and its stop hook sends an agent back once', async () => {
  const project = new TestProject(LAYERS);
  const say = async (input: string): Promise<{ decision?: string; reason?: string; systemMessage?: string }> => {
    const { out, code } = await runCli(project, ['hook-architecture-stop'], {}, input);
    expect(code).toBe(0);
    return JSON.parse(out) as { decision?: string };
  };
  try {
    mkdirSync(join(project.home, '.claude'));
    // A repository without a commit has nothing to compare with, which is no reason to hold anybody up.
    project.git('init', '-q');
    expect(await say('{}')).toEqual({ systemMessage: expect.stringContaining('could not check') as string });
    project.commitAll();

    const first = await runCli(project, ['setup', '--yes', '--json']);
    expect(first.code, first.err).toBe(0);
    const { result } = JSON.parse(first.out) as { result: { verdict: string; changes: { repository: string[] } } };
    expect(result.verdict).toBe('ready');
    expect(result.changes.repository.sort()).toEqual([CLAUDE_SETTINGS, CODEX_HOOKS, 'AGENTS.md', 'CLAUDE.md']);
    expect(project.git('status', '--porcelain')).toBe('?? AGENTS.md\n?? CLAUDE.md\n');
    const before = fingerprint(project.root);
    const second = await runCli(project, ['setup', '--yes', '--json']);
    expect((JSON.parse(second.out) as { result: typeof result }).result.changes).toEqual({ repository: [], user: [] });
    expect(fingerprint(project.root)).toEqual(before);

    expect(await say('{}')).toEqual({});
    project.write({ 'src/low/base.ts': UPWARDS });
    const back = await say('{"stop_hook_active":false}');
    expect(back.decision).toBe('block');
    expect(back.reason).toContain('forbidden-edge:low:high');
    expect(await say('{"stop_hook_active":true}')).toEqual({ systemMessage: back.reason });
    expect((await runCli(project, ['architecture'])).code).toBe(1);

    expect((await runCli(project, ['uninstall', '--project'])).code).toBe(0);
    expect(project.git('status', '--porcelain')).toBe(' M src/low/base.ts\n');
  } finally {
    project.delete();
  }
});
