/**
 * TypeScript and JavaScript files that something other than an import loads:
 * a test runner, a framework that goes by file names, a tool, package.json,
 * a script or a container. The code reachable from them is what runs.
 */
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { projectFiles } from '../platform/project-listing.js';
import type { ScipDatabase } from '../storage/db.js';
import { SourcePaths } from './source-paths.js';

/**
 * `test`: run by a test runner. `framework`: found by its name or folder. `tool`: configuration of a tool.
 * `package`: published by package.json. `launch`: named by a script, workflow, page or component of another
 * language. `configured`: an entry root of `.scipquery.json`.
 */
export type EntryReason = 'test' | 'framework' | 'tool' | 'package' | 'launch' | 'configured';

const TEST_ENTRY = /\.(?:test|spec|bench|benchmark|stories|story|e2e|cy|test-d)\.[cm]?[jt]sx?$/;
const TOOL_CONFIG =
  /(?:^|\/)(?:\.[^/]+|[^/]+\.(?:config|setup|workspace|conf)(?:\.[\w-]+)?|gulpfile|gruntfile|jakefile)\.[cm]?[jt]s$/i;
/** Dot folders tools and services read. Others hold notes and state. */
const TOOL_FOLDER =
  /(?:^|\/)\.(?:github|gitlab|circleci|husky|buildkite|vscode|devcontainer|docker|storybook|ladle|vitepress|vuepress|changeset|yarn)\//;
const LAUNCHES =
  /(?:^|\/)(?:(?:Docker|Container)file[^/]*|Makefile|Procfile|Justfile|Taskfile\.ya?ml|crontab|(?:wrangler|vercel|netlify|serverless|deno|app|project|firebase|turbo|nx|docker-compose[\w.-]*|compose)\.(?:jsonc?|ya?ml)|[^/]+\.(?:sh|bash|zsh|ps1|cmd|bat|toml|tf|hcl|html|vue|svelte|astro|mdx|service|plist|ipynb|py|rb|go|rs))$/i;
/** Data and settings count as launching only at the root of a package, and not when a tool wrote them down for itself. */
const PACKAGE_SETTINGS = /(?:^|\/)[^/]+\.(?:json[c5]?|ya?ml)$/;
/** Settings that say what holds for a file, not that something runs it. */
const POLICIES = /(?:^|\/)(?:\.scipquery|\.eslintrc|\.dependency-cruiser|[jt]sconfig[\w.-]*)\.json$/;
const RECORDS =
  /(?:^|[/._-])(?:lock|baseline|snapshot|report|cache|history|results?|coverage|manifest-?lock)s?(?:$|[._-])/i;
const COMPONENT = /\.(?:vue|svelte|astro|mdx)$/;
const MAX_LAUNCH_BYTES = 1_000_000;

const FILE_ENDING = /\.[cm]?[jt]sx?\b/g;
const IN_PATH = /[\w@./()[\]+-]/;
/** `"plugins": ["./plugins/with-icon"]` */
const NAMED_MODULE = /(?<=["'`])\.{1,2}\/[\w@./()[\]+-]+(?=["'`])/g;
/** `deploy "$HERE/resizer"` for a folder with an index file. */
const NAMED_FOLDER = /(?<=\/)[\w@.-]+(?=["'`\s,;)]|$)/gm;
const COMPONENT_IMPORT = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)(["'])([^"'\n]+)\1/g;

const CODE = String.raw`\.[cm]?[jt]sx?$`;

interface Framework {
  /** Any of these packages in the nearest package.json that has one. */
  packages: readonly string[];
  /** Files it loads, from the folder of that package.json. */
  files?: RegExp;
  /** Setting of its configuration file that lists files or folders, and what it uses without the setting. */
  setting?: { config: RegExp; name: string; otherwise: readonly string[] };
}

const FRAMEWORKS: readonly Framework[] = [
  {
    packages: ['next'],
    files: new RegExp(
      String.raw`^(?:src/)?(?:app/(?:.*/)?(?:page|layout|template|loading|error|not-found|global-error|global-not-found|forbidden|unauthorized|default|route|head|(?:opengraph|twitter)-image\d*|(?:apple-)?icon\d*|sitemap|robots|manifest)|pages/.+|middleware|proxy|instrumentation|instrumentation-client|mdx-components)${CODE}`,
    ),
  },
  { packages: ['expo-router'], files: new RegExp(`^(?:src/)?app/.+${CODE}`) },
  {
    packages: ['@remix-run/react', '@remix-run/dev', '@react-router/dev'],
    files: new RegExp(String.raw`^app/(?:root|routes|entry\.(?:client|server)|routes/.+)${CODE}`),
  },
  {
    packages: ['@sveltejs/kit'],
    files: new RegExp(
      String.raw`^src/(?:routes/(?:.*/)?\+[^/]+|hooks(?:\.(?:client|server))?|params/[^/]+|service-worker|instrumentation\.server)${CODE}`,
    ),
  },
  {
    packages: ['astro'],
    files: new RegExp(`^src/(?:pages/.+|content/config|content\\.config|middleware|actions/index)${CODE}`),
  },
  {
    packages: ['nuxt'],
    files: new RegExp(
      `^(?:app/|src/)?(?:pages|layouts|middleware|plugins|components|composables|utils|server|modules|app|error)(?:/.+)?${CODE}`,
    ),
  },
  { packages: ['gatsby'], files: new RegExp(`^(?:src/(?:pages|templates|api)/.+|gatsby-[a-z]+)${CODE}`) },
  {
    packages: ['@tanstack/react-router', '@tanstack/react-start', '@tanstack/solid-router'],
    files: new RegExp(`^(?:src|app)/(?:routes/.+|router|client|server|ssr|start)${CODE}`),
  },
  {
    packages: ['@solidjs/start'],
    files: new RegExp(`^src/(?:routes/.+|entry-(?:client|server)|app|middleware)${CODE}`),
  },
  { packages: ['vercel', '@vercel/node', '@vercel/edge'], files: new RegExp(`^api/.+${CODE}`) },
  {
    packages: ['@netlify/functions', '@netlify/edge-functions'],
    files: new RegExp(`^netlify/(?:edge-)?functions/.+${CODE}`),
  },
  {
    packages: ['@trigger.dev/sdk'],
    setting: { config: /^trigger\.config\.[cm]?[jt]s$/, name: 'dirs', otherwise: ['src/trigger', 'trigger'] },
  },
  {
    packages: ['drizzle-orm', 'drizzle-kit'],
    setting: { config: /^drizzle[\w.-]*\.config\.[cm]?[jt]s$/, name: 'schema', otherwise: [] },
  },
];
/** Edge functions Supabase deploys by folder, whatever package.json says. */
const SUPABASE_FUNCTION = new RegExp(`(?:^|/)supabase/functions/[^/]+/index${CODE}`);

/** Why each file that something loads is loaded. `files` are the TypeScript and JavaScript files of the project. */
export function entryPoints(db: ScipDatabase, files: readonly string[]): Map<string, EntryReason> {
  const { projectRoot: root, entryRoots } = db.config;
  const all = projectFiles(root);
  const paths = new SourcePaths(files);
  const packages = all.filter((file) => /(?:^|\/)package\.json$/.test(file)).flatMap((file) => readPackage(root, file));
  const reasons = new Map<string, EntryReason>();
  const add = (reason: EntryReason, found: Iterable<string>): void => {
    for (const file of found) if (!reasons.has(file)) reasons.set(file, reason);
  };

  add(
    'configured',
    files.filter(
      (file) =>
        entryRoots?.files?.includes(file) || entryRoots?.pathPrefixes?.some((prefix) => file.startsWith(prefix)),
    ),
  );
  add(
    'test',
    files.filter((file) => TEST_ENTRY.test(file)),
  );
  for (const { folder, published } of packages)
    for (const target of published) add('package', paths.published(target, folder));
  for (const framework of FRAMEWORKS) add('framework', frameworkFiles(root, framework, packages, files, all));
  add(
    'framework',
    files.filter((file) => SUPABASE_FUNCTION.test(file)),
  );
  add(
    'tool',
    files.filter((file) => TOOL_CONFIG.test(file) || TOOL_FOLDER.test(file)),
  );

  const packageFolders = new Set(packages.map(({ folder }) => folder));
  const launches = (file: string): boolean =>
    LAUNCHES.test(file) ||
    TOOL_FOLDER.test(file) ||
    (PACKAGE_SETTINGS.test(file) && packageFolders.has(folderOf(file)) && !RECORDS.test(file) && !POLICIES.test(file));
  const code = new Set(files);
  for (const file of all) {
    if (code.has(file) || !launches(file)) continue;
    const text = readSmall(join(root, file));
    if (text === null) continue;
    const folder = folderOf(file);
    for (const name of namedFiles(text)) add('launch', paths.named(name, folder));
    for (const [name] of [...text.matchAll(NAMED_MODULE), ...text.matchAll(NAMED_FOLDER)])
      add('launch', paths.at(name, folder));
    if (COMPONENT.test(file))
      for (const [, , name] of text.matchAll(COMPONENT_IMPORT)) add('launch', paths.imported(name!, folder));
  }
  return reasons;
}

/** Runs of path characters up to the last source file ending in each. Looked for from the ending, because some texts are one long run. */
function namedFiles(text: string): string[] {
  const ends = new Map<number, number>();
  let start = 0;
  let end = -1;
  for (const { index, 0: ending } of text.matchAll(FILE_ENDING)) {
    let from = index;
    while (from > Math.max(end, 0) && IN_PATH.test(text[from - 1]!)) from -= 1;
    if (from !== end) start = from;
    end = index + ending.length;
    if (start < index) ends.set(start, end);
  }
  return [...ends].map(([from, to]) => text.slice(from, to));
}

interface PackageFile {
  folder: string;
  dependencies: ReadonlySet<string>;
  /** Paths and patterns others can import or run. */
  published: readonly string[];
}

function readPackage(root: string, file: string): PackageFile[] {
  let manifest: Record<string, unknown>;
  try {
    manifest = JSON.parse(readFileSync(join(root, file), 'utf8')) as Record<string, unknown>;
  } catch {
    return [];
  }
  if (manifest === null || typeof manifest !== 'object') return [];
  const named = ['dependencies', 'devDependencies', 'peerDependencies'].flatMap((field) =>
    Object.keys(manifest[field] ?? {}),
  );
  const published = ['main', 'module', 'types', 'typings', 'browser', 'react-native', 'exports', 'bin'].flatMap(
    (field) => strings(manifest[field]),
  );
  return [{ folder: folderOf(file), dependencies: new Set(named), published }];
}

const strings = (value: unknown): string[] =>
  typeof value === 'string' ? [value] : value && typeof value === 'object' ? Object.values(value).flatMap(strings) : [];

function frameworkFiles(
  root: string,
  { packages, files: pattern, setting }: Framework,
  manifests: readonly PackageFile[],
  files: readonly string[],
  all: readonly string[],
): string[] {
  return manifests
    .filter(({ dependencies }) => packages.some((name) => dependencies.has(name)))
    .flatMap(({ folder }) => {
      const prefix = folder && `${folder}/`;
      const own = files.filter((file) => file.startsWith(prefix));
      const listed = setting
        ? all
            .filter((file) => folderOf(file) === folder && setting.config.test(file.slice(prefix.length)))
            .flatMap((file) => listSetting(readSmall(join(root, file)) ?? '', setting.name))
        : [];
      const places = listed.length > 0 ? listed : (setting?.otherwise ?? []);
      return own.filter((file) => {
        const path = file.slice(prefix.length);
        return pattern?.test(path) || places.some((place) => isAt(path, place));
      });
    });
}

/** The strings after `name:` in a configuration file, one or a list. */
function listSetting(text: string, name: string): string[] {
  const value = new RegExp(String.raw`\b${name}\s*:\s*(\[[^\]]*\]|["'\`][^"'\`]+["'\`])`).exec(text)?.[1] ?? '';
  return [...value.matchAll(/["'`]([^"'`]+)["'`]/g)].map(([, place]) => place!.replace(/^\.\//, '').replace(/\/$/, ''));
}

const isAt = (path: string, place: string): boolean =>
  path === place || path.startsWith(`${place}/`) || (/[*{]/.test(place) && globPattern(place).test(path));

const GLOB: Readonly<Record<string, string>> = {
  '**/': '(?:.*/)?',
  '**': '.*',
  '*': '[^/]*',
  '?': '[^/]',
  '{': '(?:',
  '}': ')',
  ',': '|',
};

const globPattern = (glob: string): RegExp =>
  new RegExp(`^${glob.replace(/\*\*\/|\*\*|[*?{},]|[.+^$()|[\]\\]/g, (part) => GLOB[part] ?? `\\${part}`)}$`);

function readSmall(path: string): string | null {
  try {
    return statSync(path).size > MAX_LAUNCH_BYTES ? null : readFileSync(path, 'utf8');
  } catch {
    return null;
  }
}

const folderOf = (file: string): string => file.slice(0, Math.max(0, file.lastIndexOf('/')));
