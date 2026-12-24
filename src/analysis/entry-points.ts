/**
 * TypeScript and JavaScript files that something other than an import loads:
 * a test runner, a framework that goes by file names, a tool, package.json,
 * a script or a container. The code reachable from them is what runs.
 */
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { projectFiles } from '../platform/project-listing.js';
import type { ScipDatabase } from '../storage/db.js';
import { entryRoots } from './entry-roots.js';
import { folderOf, PACKAGE_FILE, type PackageFile, readPackages, withoutOffers } from './package-files.js';
import { SourcePaths } from './source-paths.js';

/**
 * `test`: run by a test runner. `framework`: found by its name or folder. `tool`: configuration of a tool.
 * `package`: published by package.json. `launch`: named by a script, workflow, page or component of another
 * language. `configured`: an entry root of `.scipquery.json`. `example`: there for people to read and run.
 */
export type EntryReason = 'test' | 'framework' | 'tool' | 'package' | 'launch' | 'configured' | 'example';

const TEST_ENTRY = /\.(?:test|spec|bench|benchmark|stories|story|e2e|cy|test-d)\.[cm]?[jt]sx?$/;
/** Not below `src`, where such a folder is part of the program. */
const EXAMPLE = /^(?:(?!src\/)[^/]+\/)*?(?:examples?|demos?|samples?|playgrounds?)\//;
/** Whether a file is there for people to read and run. */
export const isExample = (file: string): boolean => EXAMPLE.test(file);
const TOOL_CONFIG =
  /(?:^|\/)(?:\.[^/]+|[^/]+\.(?:config|setup|workspace|conf)(?:\.[\w-]+)?|gulpfile|gruntfile|jakefile)\.[cm]?[jt]s$/i;
/** Compiled JSX imports these by itself. */
const JSX_RUNTIME = /(?:^|\/)jsx-(?:dev-)?runtime(?:\/index)?\.[cm]?[jt]sx?$/;
/** Dot folders tools and services read. Others hold notes and state. */
const TOOL_FOLDER =
  /(?:^|\/)\.(?:github|gitlab|circleci|husky|buildkite|vscode|devcontainer|docker|storybook|ladle|vitepress|vuepress|changeset|yarn)\//;
/** What is written for people there. It names files and runs none. */
const PROSE = /(?:\.(?:md|txt|rst)|(?:^|\/)CODEOWNERS)$/;
const LAUNCHES =
  /(?:^|\/)(?:(?:Docker|Container)file[^/]*|Makefile|Procfile|Justfile|Taskfile\.ya?ml|crontab|(?:wrangler|vercel|netlify|serverless|deno|app|project|firebase|turbo|nx|docker-compose[\w.-]*|compose)\.(?:jsonc?|ya?ml)|[^/]+\.(?:sh|bash|zsh|ps1|cmd|bat|toml|tf|hcl|html|vue|svelte|astro|mdx|service|plist|ipynb|py|rb|go|rs))$/i;
/** Data and settings count as launching only at the root of a package, and not when a tool wrote them down for itself. */
const PACKAGE_SETTINGS = /(?:^|\/)[^/]+\.(?:json[c5]?|ya?ml)$/;
/** Settings that say what holds for a file, not that something runs it. */
const POLICIES = /(?:^|\/)(?:\.scipquery|\.eslintrc|\.dependency-cruiser|[jt]sconfig[\w.-]*)\.json$/;
const RECORDS =
  /(?:^|[/._-])(?:lock|baseline|snapshot|report|cache|history|results?|coverage|manifest-?lock)s?(?:$|[._-])/i;
const IS_FILE = /\.[cm]?[jt]sx?$/;
const COMPONENT = /\.(?:vue|svelte|astro|mdx)$/;
const MAX_LAUNCH_BYTES = 1_000_000;

const FILE_ENDING = /\.[cm]?[jt]sx?\b/g;
const IN_PATH = /[\w@./()[\]+-]/;
/** `"plugins": ["./plugins/with-icon"]` */
const NAMED_MODULE = /(?<=["'`])\.{1,2}\/[\w@./()[\]+-]+(?=["'`])/g;
/** `deploy "$HERE/resizer"` for a folder with an index file. */
const NAMED_FOLDER = /(?<=(?:\$\w+|\$\{[^}\n]*\}|\))["']?\/)[\w@.-]+(?=["'`\s,;)]|$)/gm;
/** `${origin}/src/worker` and `"/src/main"`, from the folder a server serves. */
const NAMED_FROM_ROOT = /(?<=["'`}])\/[\w@.-]+\/[\w@./-]+(?=["'`])/g;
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

/** How a package lets others import a file. */
export interface Offer {
  folder: string;
  /** Only this project can import it. */
  isPrivate: boolean;
  /** Whether package.json names the file, and not only a pattern such as `./*` that it fits. */
  isNamed: boolean;
}

export interface Entry {
  /** Why something loads the file, the reason that says most first. */
  reasons: EntryReason[];
  /** Packages behind the reason `package`, unless a command of one runs the file. */
  offers: Offer[];
}

/** Why each file that something loads is loaded. `files` are the TypeScript and JavaScript files of the project. */
export function entryPoints(db: ScipDatabase, files: readonly string[]): Map<string, Entry> {
  const { projectRoot: root } = db.config;
  const configured = entryRoots(db.config);
  const all = projectFiles(root);
  const paths = new SourcePaths(files);
  const packages = readPackages(root, all);
  const entries = new Map<string, Entry>();
  const add = (reason: EntryReason, found: Iterable<string>): void => {
    for (const file of found) {
      const entry = entries.get(file) ?? { reasons: [], offers: [] };
      if (!entry.reasons.includes(reason)) entry.reasons.push(reason);
      entries.set(file, entry);
    }
  };

  const commandFiles: string[] = [];
  add(
    'configured',
    files.filter((file) => configured.hasFile(file)),
  );
  add(
    'test',
    files.filter((file) => TEST_ENTRY.test(file)),
  );
  for (const { folder, published, commands, shipped, isPrivate } of packages) {
    for (const target of [...published, ...(shipped?.filter((place) => IS_FILE.test(place)) ?? [])]) {
      const found = paths.published(target, folder, shipped);
      add('package', found);
      for (const file of found) entries.get(file)!.offers.push({ folder, isPrivate, isNamed: !target.includes('*') });
    }
    for (const target of commands) {
      const found = paths.published(target, folder, shipped);
      add('package', found);
      commandFiles.push(...found);
    }
  }
  for (const framework of FRAMEWORKS) add('framework', frameworkFiles(root, framework, packages, files, all));
  add(
    'framework',
    files.filter((file) => SUPABASE_FUNCTION.test(file)),
  );
  add(
    'tool',
    files.filter((file) => TOOL_CONFIG.test(file) || TOOL_FOLDER.test(file) || JSX_RUNTIME.test(file)),
  );
  add('example', files.filter(isExample));
  add('launch', launchedFiles(root, all, packages, paths, new Set(files)));
  for (const file of commandFiles) entries.get(file)!.offers = [];
  return entries;
}

/** What scripts, workflows, pages, components and settings name. */
function* launchedFiles(
  root: string,
  all: readonly string[],
  packages: readonly PackageFile[],
  paths: SourcePaths,
  code: ReadonlySet<string>,
): Iterable<string> {
  const packageFolders = new Set(packages.map(({ folder }) => folder));
  const launches = (file: string): boolean =>
    LAUNCHES.test(file) ||
    (TOOL_FOLDER.test(file) && !PROSE.test(file)) ||
    (PACKAGE_SETTINGS.test(file) && packageFolders.has(folderOf(file)) && !RECORDS.test(file) && !POLICIES.test(file));
  for (const file of all) {
    const text = !code.has(file) && launches(file) ? readSmall(join(root, file)) : null;
    if (text !== null) yield* leadingFrom(file, PACKAGE_FILE.test(file) ? withoutOffers(text) : text, paths);
  }
}

function leadingFrom(file: string, text: string, paths: SourcePaths): string[] {
  const folder = folderOf(file);
  const modules = [...text.matchAll(NAMED_MODULE), ...text.matchAll(NAMED_FOLDER)];
  const imports = COMPONENT.test(file) ? [...text.matchAll(COMPONENT_IMPORT)] : [];
  return [
    ...namedFiles(text).flatMap((name) => paths.named(name, folder)),
    ...modules.flatMap(([name]) => paths.at(name, folder)),
    ...[...text.matchAll(NAMED_FROM_ROOT)].flatMap(([name]) => paths.fromAbove(name, folder)),
    ...imports.flatMap(([, , name]) => paths.imported(name!, folder)),
  ];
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
