/** Files that a framework or a tool finds by their name, their folder or a setting. */
import { join, posix } from 'node:path';
import { withoutBraces } from '../domain/path-glob.js';
import { folderOf, type PackageFile } from './package-files.js';
import { readSmall } from './small-files.js';

const CODE = String.raw`\.[cm]?[jt]sx?$`;

interface Framework {
  /** Any of these packages in a package.json says that the framework works on its folder. */
  packages: readonly string[];
  /** So does a file of this name, without its ending, which may be in a folder of the package. */
  config?: RegExp;
  /** Files it loads, from that folder. */
  files?: RegExp;
  /** Setting in the file with that name that lists files or folders, and what counts without it. */
  setting?: { name: string; otherwise: readonly string[] };
  /** What a file has to hold for the framework to care. */
  holds?: RegExp;
}

const FRAMEWORKS: readonly Framework[] = [
  {
    packages: ['next'],
    config: /^next\.config$/,
    files: new RegExp(
      String.raw`^(?:src/)?(?:app/(?:.*/)?(?:page|layout|template|loading|error|not-found|global-error|global-not-found|forbidden|unauthorized|default|route|head|(?:opengraph|twitter)-image\d*|(?:apple-)?icon\d*|sitemap|robots|manifest)|pages/.+|middleware|proxy|instrumentation|instrumentation-client|mdx-components)${CODE}`,
    ),
  },
  { packages: ['expo-router'], files: new RegExp(`^(?:src/)?app/.+${CODE}`) },
  {
    packages: ['@remix-run/react', '@remix-run/dev', '@react-router/dev'],
    config: /^(?:remix|react-router)\.config$/,
    files: new RegExp(String.raw`^app/(?:root|routes|entry\.(?:client|server)|routes/.+)${CODE}`),
  },
  {
    packages: ['@sveltejs/kit'],
    config: /^svelte\.config$/,
    files: new RegExp(
      String.raw`^src/(?:routes/(?:.*/)?\+[^/]+|hooks(?:\.(?:client|server))?|params/[^/]+|params|env|service-worker|instrumentation\.server)${CODE}`,
    ),
  },
  {
    packages: ['astro'],
    config: /^astro\.config$/,
    files: new RegExp(`^src/(?:pages/.+|content/config|content\\.config|middleware|actions/index)${CODE}`),
  },
  {
    packages: ['nuxt'],
    config: /^nuxt\.config$/,
    files: new RegExp(
      `^(?:app/|src/)?(?:pages|layouts|middleware|plugins|components|composables|utils|server|modules|app|error)(?:/.+)?${CODE}`,
    ),
  },
  {
    packages: ['gatsby'],
    config: /^gatsby-config$/,
    files: new RegExp(`^(?:src/(?:(?:pages|templates|api)/.+|html)|gatsby-[a-z]+)${CODE}`),
  },
  {
    packages: ['@docusaurus/core'],
    config: /^docusaurus\.config$/,
    files: new RegExp(`^src/(?:pages|theme)/.+${CODE}`),
  },
  {
    packages: ['@tanstack/react-router', '@tanstack/react-start', '@tanstack/solid-router'],
    files: new RegExp(`^(?:src|app)/(?:routes/.+|router|client|server|ssr|start)${CODE}`),
  },
  {
    packages: ['@solidjs/start'],
    files: new RegExp(`^src/(?:routes/.+|entry-(?:client|server)|app|middleware)${CODE}`),
  },
  {
    packages: ['@strapi/strapi'],
    files: new RegExp(
      `^(?:config/.+|database/migrations/.+|src/(?:index|admin/app|(?:api|extensions|policies|middlewares|components)/.+))${CODE}`,
    ),
  },
  { packages: ['vercel', '@vercel/node', '@vercel/edge'], files: new RegExp(`^api/.+${CODE}`) },
  {
    packages: ['@netlify/functions', '@netlify/edge-functions'],
    files: new RegExp(`^netlify/(?:edge-)?functions/.+${CODE}`),
  },
  {
    packages: ['@trigger.dev/sdk'],
    config: /^trigger\.config$/,
    setting: { name: 'dirs', otherwise: ['src/trigger', 'trigger'] },
  },
  {
    packages: ['drizzle-orm', 'drizzle-kit'],
    config: /^drizzle[\w.-]*\.config$/,
    setting: { name: 'schema', otherwise: [] },
  },
  {
    // It makes code from the queries in these files, which may be all that they are for.
    packages: ['@graphql-codegen/cli'],
    config: /^(?:codegen[\w.-]*|\.graphqlrc|graphql\.config)$/,
    setting: { name: 'documents', otherwise: [] },
    holds: /\b(?:gql|graphql)\b/,
  },
];
/** Edge functions Supabase deploys by folder, whatever package.json says. */
const SUPABASE_FUNCTION = new RegExp(`(?:^|/)supabase/functions/[^/]+/index${CODE}`);
/** `migrations/20260114-add-index.ts` or `migrations/1.4/0012_users/up.ts`. Whatever runs these reads the folder. */
const NUMBERED_STEP = new RegExp(
  String.raw`(?:^|/)(?:migrations?|seeds?|seeders?)/(?:[^/]+/)*(?:migration|v)?\d[^/]*(?:/[^/]+)?${CODE}`,
  'i',
);

/** Whether a file is one of many that somebody reads a folder for, by the number or the date in its name. */
export const isNumberedStep = (file: string): boolean => NUMBERED_STEP.test(file);

/** `manifests` are all package.json of the project, `files` its code, and `all` everything in it. */
export function frameworkFiles(
  root: string,
  manifests: readonly PackageFile[],
  files: readonly string[],
  all: readonly string[],
): string[] {
  return [
    ...FRAMEWORKS.flatMap((framework) => filesOf(framework, root, manifests, files, all)),
    ...files.filter((file) => SUPABASE_FUNCTION.test(file) || isNumberedStep(file)),
  ];
}

function filesOf(
  { packages, config, files: pattern, setting, holds }: Framework,
  root: string,
  manifests: readonly PackageFile[],
  files: readonly string[],
  all: readonly string[],
): string[] {
  const configs = config ? all.filter((file) => IS_CONFIG.test(file) && config.test(stemOf(file))) : [];
  const folders = new Set([
    ...manifests
      .filter(({ dependencies }) => packages.some((name) => dependencies.has(name)))
      .map(({ folder }) => folder),
    ...configs.map(folderOf),
  ]);
  const found = [...folders].flatMap((folder) => {
    const prefix = folder && `${folder}/`;
    const listed = configs
      .filter((file) => setting && folderOf(file) === folder)
      .flatMap((file) => listSetting(readSmall(join(root, file)) ?? '', setting!.name));
    const isListed = (listed.length > 0 ? listed : (setting?.otherwise ?? [])).map((place) => isAt(prefix + place));
    return files.filter(
      (file) =>
        (file.startsWith(prefix) && pattern?.test(file.slice(prefix.length))) ||
        isListed.some((holdsIt) => holdsIt(file)),
    );
  });
  return holds ? found.filter((file) => holds.test(readSmall(join(root, file)) ?? '')) : found;
}

const IS_CONFIG = /\.(?:[cm]?[jt]s|json|ya?ml)$/;
const stemOf = (file: string): string => posix.basename(file).replace(IS_CONFIG, '');

/** The strings after `name:` in a configuration file, one or a list. */
function listSetting(text: string, name: string): string[] {
  const value = new RegExp(
    String.raw`\b${name}["']?\s*:\s*(\[[^\]]*\]|["'\`][^"'\`]+["'\`]|[\w@.{,}/*-]+$|(?:\n\s*-.+)+)`,
    'm',
  ).exec(text)?.[1];
  return [...(value ?? '').matchAll(/["'`]([^"'`]+)["'`]|(?<=^|-\s*)([\w@.{,}/*-]+)$/gm)].map(([, quoted, bare]) =>
    (quoted ?? bare)!.replace(/\/$/, ''),
  );
}

/** Whether a file is the one a setting names, or in the folder it names, or fits its pattern. */
function isAt(place: string): (file: string) => boolean {
  const paths = withoutBraces(posix.normalize(place));
  const patterns = paths.filter((path) => path.includes('*')).map(globPattern);
  return (file) =>
    paths.some((path) => file === path || file.startsWith(`${path}/`)) ||
    patterns.some((pattern) => pattern.test(file));
}

const GLOB: Readonly<Record<string, string>> = {
  '**/': '(?:.*/)?',
  '**': '.*',
  '*': '[^/]*',
  '?': '[^/]',
};

const globPattern = (glob: string): RegExp =>
  new RegExp(`^${glob.replace(/\*\*\/|\*\*|[*?]|[.+^$(){}|[\]\\]/g, (part) => GLOB[part] ?? `\\${part}`)}$`);
