/** Where frameworks look for the files that answer requests or show a page, and what paths they give them. */

/** What a file exports to answer requests of a method, or of any. `default` is what it exports by default. */
export type Answers = readonly (readonly [name: string, method: string | undefined])[];

export interface Convention {
  /** Packages, any of which the package.json beside its folders names. */
  packages: RegExp;
  /** Or a file with this name stands there. */
  config?: string;
  folders: readonly string[];
  /** Files below them that answer. The first group is the path, and the second a method. */
  file: RegExp;
  answers: Answers;
  /** They show something to people, who come by a link. */
  isPage?: true;
  /** The parts of the path, with `[id]` for what can be anything, `[...rest]` for all that follows, and a `?` behind what can be missing. */
  parts: (path: string) => string[] | null;
}

const CODE = String.raw`(?:\.(?:web|native|ios|android))?\.[cm]?[jt]sx?$`;
const METHOD = String.raw`(?:\.(get|post|put|patch|delete|head|options))?`;

const BY_METHOD: Answers = [
  ...['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'].map((name) => [name, name.toLowerCase()] as const),
  ['ALL', undefined],
  ['fallback', undefined],
];
const PAGE: Answers = [['default', 'get']];
const DEFAULT: Answers = [['default', undefined]];

/** `(shop)/cart/@list/index` is `/cart`. `_components/list` is not for others, and `(.)photo` shows in place of another route. */
function nested(path: string): string[] | null {
  const parts = path.split('/').filter((part) => part !== '' && !/^(?:\([^.].*\)|@.*)$/.test(part));
  if (parts.some((part) => /^(?:_|\(\.)/.test(part))) return null;
  if (parts.at(-1) === 'index') parts.pop();
  return parts.map((part) => part.replace(/^\[(\[(?!\.\.\.).*\])\]$/, '$1?'));
}

/** `_shop.members.$id_.edit` is `/members/[id]/edit`, `($lang).about/route` is `/[lang]/about` or `/about`, and `_shop` no page. */
function flat(path: string): string[] | null {
  const parts = path.replace(/\/(?:route|index)$/, '').split(/[./](?![^[\]]*\])/);
  if (/^_(?!index$)/.test(parts.at(-1)!)) return null;
  return parts
    .filter((part) => !part.startsWith('_') && part !== 'index')
    .map((part) =>
      part
        .replace(/[_+]$/, '')
        .replace(/\[(.*?)\]/g, '$1')
        .replace(/^\((.*)\)$/, '$1?')
        .replace(/^\$$/, '[...rest]')
        .replace(/^\$([^?]+)/, '[$1]'),
    );
}

const NEXT = { packages: /"next"\s*:/, config: 'next.config', parts: nested };
const EXPO = { packages: /"expo-router"\s*:/, folders: ['app', 'src/app'], parts: nested };
const SVELTE = {
  packages: /"@sveltejs\/kit"\s*:/,
  config: 'svelte.config',
  folders: ['src/routes'],
  parts: nested,
};
const NITRO = { packages: /"(?:nuxt|nitropack|nitro)"\s*:/, answers: DEFAULT, parts: nested };

export const CONVENTIONS: readonly Convention[] = [
  { ...NEXT, folders: ['app', 'src/app'], file: new RegExp(`^(|.+/)route${CODE}`), answers: BY_METHOD },
  { ...NEXT, folders: ['app', 'src/app'], file: new RegExp(`^(|.+/)page${CODE}`), answers: PAGE, isPage: true },
  { ...NEXT, folders: ['pages', 'src/pages'], file: new RegExp(`^(api/.+?)${CODE}`), answers: DEFAULT },
  { ...NEXT, folders: ['pages', 'src/pages'], file: new RegExp(`^(.+?)${CODE}`), answers: PAGE, isPage: true },
  { ...EXPO, file: new RegExp(`^(.+?)\\+api${CODE}`), answers: BY_METHOD },
  { ...EXPO, file: new RegExp(`^((?:.*/)?[^+/][^/]*?)${CODE}`), answers: PAGE, isPage: true },
  { ...SVELTE, file: new RegExp(`^(|.+/)\\+server${CODE}`), answers: BY_METHOD },
  {
    ...SVELTE,
    file: new RegExp(`^(|.+/)\\+page(?:\\.server)?${CODE}`),
    answers: [
      ['load', 'get'],
      ['actions', undefined],
    ],
    isPage: true,
  },
  {
    packages: /"@(?:remix-run|react-router)\/dev"\s*:/,
    folders: ['app/routes'],
    file: new RegExp(`^(.+?)${CODE}`),
    answers: [
      ['loader', 'get'],
      ['default', 'get'],
      ['action', undefined],
    ],
    isPage: true,
    parts: flat,
  },
  {
    packages: /"astro"\s*:/,
    config: 'astro.config',
    folders: ['src/pages'],
    file: /^(.+)\.[jt]s$/,
    answers: BY_METHOD,
    parts: nested,
  },
  { ...NITRO, folders: ['server', 'src'], file: new RegExp(`^(api/.+?)${METHOD}\\.[jt]s$`) },
  { ...NITRO, folders: ['server/routes', 'src/routes'], file: new RegExp(`^(.+?)${METHOD}\\.[jt]s$`) },
  {
    packages: /"@medusajs\/(?:medusa|framework)"\s*:/,
    folders: ['src/api'],
    file: /^(|.+\/)route\.[jt]s$/,
    answers: BY_METHOD,
    parts: nested,
  },
  {
    packages: /"@solidjs\/start"\s*:/,
    folders: ['src/routes'],
    file: new RegExp(`^(.+?)${CODE}`),
    answers: [...BY_METHOD, ['default', 'get']],
    parts: nested,
  },
];
