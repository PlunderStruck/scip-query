import fc from 'fast-check';
import type { Files } from './project.js';

/** A part of the path of a route: a word, what can be anything, all that follows, or all that follows if there is any. */
export type Part = { kind: 'fixed' | 'open' | 'rest' | 'maybe'; word: string };
export type Method = 'get' | 'post' | 'patch' | 'delete';

/** What answers the requests of a path. */
export interface Route {
  parts: readonly Part[];
  /** Each with the function that its code calls, which nothing else does. */
  answers: readonly { method: Method; work: string }[];
  /** Picks one of the ways in which its file or its code can be written. */
  style: number;
}

/** Code that runs for requests of a method, or of any, and the functions that it calls. */
export interface Block {
  method?: Method;
  works: string[];
}

/** A framework, and how a program says there what answers which path. */
export interface Server {
  /** What the package.json needs to have. */
  packages: readonly string[];
  /** Files with the routes, by their paths in the program. */
  files: (routes: readonly Route[]) => Files;
  /** The code that answers a route, unless that is a function for each method. */
  blocks?: (route: Route) => Block[];
  /** Whether it has routes that take all that follows. */
  takesRest?: boolean;
  /** Code says the paths, and not the names of files. */
  isWritten?: boolean;
  /** Its routes show something to people. */
  isPage?: boolean;
}

const WORDS = ['members', 'teams', 'orders', 'user-groups', 'pay', 'list'];
const OPEN = ['id', 'key', 'slug', 'part', 'last'];

const shape = (parts: readonly Part[]): string =>
  parts.map(({ kind, word }) => (kind === 'fixed' ? word : kind)).join('/');
/** Paths of a framework that nobody could tell apart. `[[...rest]]` answers what stands before it as well. */
const shapes = (parts: readonly Part[]): string[] =>
  parts.at(-1)?.kind === 'maybe'
    ? [shape(parts.slice(0, -1)), shape([...parts.slice(0, -1), { kind: 'rest', word: '' }])]
    : [shape(parts)];

/** Routes, no two of which have the same path. Those that are no pages stand below `/api`. */
export const routesOf = ({ takesRest = false, isPage = false }: Server): fc.Arbitrary<Route[]> => {
  const middle = fc.oneof(
    { weight: 2, arbitrary: fc.record({ kind: fc.constant('fixed' as const), word: fc.constantFrom(...WORDS) }) },
    { weight: 1, arbitrary: fc.constant({ kind: 'open' as const, word: '' }) },
  );
  const end = takesRest ? fc.constantFrom('rest' as const, 'maybe' as const) : fc.constant(undefined);
  const route = fc.record({
    first: fc.constantFrom(...WORDS),
    middle: fc.array(middle, { maxLength: 3 }),
    end: fc.option(end, { nil: undefined, freq: 4 }),
    methods: fc.uniqueArray(fc.constantFrom<Method>('get', 'post', 'patch', 'delete'), { minLength: 1, maxLength: 3 }),
    style: fc.nat(11),
  });
  return fc.array(route, { minLength: 1, maxLength: 6 }).map((all) => {
    const taken = new Set<string>();
    let works = 0;
    return all.flatMap(({ first, middle: some, end: last, methods: any, style }) => {
      const methods: Method[] = isPage ? ['get'] : any;
      const words: Part[] = [{ kind: 'fixed', word: first }, ...some, ...(last ? [{ kind: last, word: '' }] : [])];
      const parts = [
        ...(isPage ? [] : [{ kind: 'fixed' as const, word: 'api' }]),
        ...words.map((part, at) => (part.kind === 'fixed' ? part : { ...part, word: OPEN[at]! })),
      ];
      const own = shapes(parts);
      if (own.some((one) => taken.has(one))) return [];
      for (const one of own) taken.add(one);
      return [{ parts, style, answers: methods.map((method) => ({ method, work: `work${(works += 1)}` })) }];
    });
  });
};

/** A path that somebody may ask a route for: with something in place of what can be anything. */
export const pathTo = ({ parts }: Route, put: (part: Part) => string, more: number): string =>
  `/${parts
    .flatMap((part) => {
      if (part.kind === 'fixed') return [part.word];
      if (part.kind === 'open') return [put(part)];
      return ['one', 'two'].slice(0, part.kind === 'rest' ? 1 + (more % 2) : more % 3);
    })
    .join('/')}`;

/** How well a route fits a path, part by part, or null: a word goes before what can be anything, and that before the rest. */
function fitting({ parts }: Route, asked: readonly string[]): number[] | null {
  const last = parts.at(-1)!;
  const takesRest = last.kind === 'rest' || last.kind === 'maybe';
  const before = takesRest ? parts.slice(0, -1) : parts;
  const isLong = last.kind === 'rest' ? asked.length > before.length : asked.length >= before.length;
  if (takesRest ? !isLong : asked.length !== before.length) return null;
  if (!before.every((part, at) => part.kind === 'open' || part.word === asked[at])) return null;
  return [...before.map((part) => (part.kind === 'open' ? 1 : 0)), ...(takesRest ? [2] : [])];
}

/** The functions that run for a request, or for any request of a path when nobody says which. */
export function running(server: Server, routes: readonly Route[], path: string, method?: Method): string[] {
  const { isWritten = false, blocks = blocksByMethod } = server;
  const able =
    isWritten && method ? routes.filter(({ answers }) => answers.some((one) => one.method === method)) : routes;
  const found = answering(isWritten, able, path).flatMap(blocks);
  const same = found.filter((one) => one.method === method);
  const meant = method === undefined ? found : same.length > 0 ? same : found.filter((one) => !one.method);
  return meant.flatMap(({ works }) => works).sort();
}

const blocksByMethod = ({ answers }: Route): Block[] => answers.map(({ method, work }) => ({ method, works: [work] }));

/** The routes that answer a path, as frameworks have it, and of those that code declares the ones that say the most of it. */
function answering(isWritten: boolean, routes: readonly Route[], path: string): Route[] {
  const asked = path
    .replace(/[?#].*$/, '')
    .split('/')
    .filter(Boolean);
  const fits = routes.flatMap((route) => {
    const how = fitting(route, asked);
    return how ? [{ route, how }] : [];
  });
  const said = ({ how }: { how: number[] }): number => how.filter((one) => one === 0).length;
  if (isWritten) return fits.filter((one) => said(one) === Math.max(...fits.map(said))).map(({ route }) => route);
  const [best] = fits.sort((left, right) => (left.how.join('') < right.how.join('') ? -1 : 1));
  return best ? [best.route] : [];
}

export const declared = ({ answers }: Route): string => answers.map(({ work }) => `function ${work}() {}\n`).join('');

/** `export function GET() { … }`, written in some way. */
const byMethod = (route: Route): string =>
  declared(route) +
  route.answers
    .map(({ method, work }, at) => {
      const name = method.toUpperCase();
      return [
        `export async function ${name}() {\n  return ${work}();\n}\n`,
        `export const ${name} = async () => ${work}();\n`,
        `const handle${at} = () => ${work}();\nexport { handle${at} as ${name} };\n`,
        `import { checked } from 'checks';\nexport const ${name} = checked(async () => {\n  ${work}();\n});\n`,
      ][route.style % 4]!;
    })
    .join('');

export const file = (path: string, text: string): Files => ({ [path]: text });
export const merged = (all: readonly Files[]): Files => Object.assign({}, ...all) as Files;

const bracketed = ({ kind, word }: Part): string =>
  ({ fixed: word, open: `[${word}]`, rest: `[...${word}]`, maybe: `[[...${word}]]` })[kind];
export const folders = ({ parts }: Route): string => parts.map(bracketed).join('/');
/** Folders that are not in the path of a page or a route. */
export const grouped = (route: Route): string => {
  const parts = route.parts.map(bracketed);
  if (route.style % 3 === 1) parts.splice(1 + (route.style % parts.length), 0, '(shop)');
  return parts.join('/');
};
export const eachRoute =
  (written: (route: Route) => Files): Server['files'] =>
  (routes) =>
    merged(routes.map(written));

/** `src/app`, and in some programs just `app`. */
export const inApp = (routes: readonly Route[]): string => (routes[0]!.style % 2 ? 'src/app' : 'app');

/** One for what only gets something, and one for all else. */
const loaderAndAction = ({ answers }: Route): Block[] => {
  const of = (isGet: boolean): string[] =>
    answers.filter(({ method }) => (method === 'get') === isGet).map(({ work }) => work);
  return [{ method: 'get' as const, works: of(true) }, { works: of(false) }].filter(({ works }) => works.length > 0);
};

export const writtenPath = (parts: readonly Part[], from: number): string =>
  `/${parts
    .slice(from)
    .map(({ kind, word }) => (kind === 'open' ? `:${word}` : word))
    .join('/')}`;

export const SERVERS: Readonly<Record<string, Server>> = {
  'next app': {
    packages: ['next'],
    takesRest: true,
    files: (routes) =>
      merged(routes.map((route) => file(`${inApp(routes)}/${grouped(route)}/route.ts`, byMethod(route)))),
  },
  'next pages': {
    packages: ['next'],
    takesRest: true,
    blocks: ({ answers }) => [{ works: answers.map(({ work }) => work) }],
    files: eachRoute((route) => {
      const isFolder = route.style % 2 && route.parts.every(({ kind }) => kind !== 'rest' && kind !== 'maybe');
      const work = route.answers.map(
        ({ method, work: name }) => `  if (request.method === '${method.toUpperCase()}') ${name}();\n`,
      );
      return file(
        `pages/${folders(route)}${isFolder ? '/index' : ''}.ts`,
        `${declared(route)}export default function handler(request: any) {\n${work.join('')}}\n`,
      );
    }),
  },
  expo: {
    packages: ['expo-router'],
    files: (routes) =>
      merged(routes.map((route) => file(`${inApp(routes)}/${grouped(route)}+api.ts`, byMethod(route)))),
  },
  svelte: {
    packages: ['@sveltejs/kit'],
    files: eachRoute((route) => file(`src/routes/${grouped(route)}/+server.ts`, byMethod(route))),
  },
  remix: {
    packages: ['@remix-run/dev'],
    blocks: loaderAndAction,
    files: eachRoute((route) => {
      const path = route.parts.map(({ kind, word }) => (kind === 'open' ? `$${word}` : word)).join('.');
      const text = loaderAndAction(route).map(({ method, works }) => {
        const body = works.map((work) => `  ${work}();\n`).join('');
        return method
          ? `export async function loader() {\n${body}}\n`
          : `export const action = async () => {\n${body}};\n`;
      });
      return file(`app/routes/${path}${route.style % 2 ? '/route' : ''}.ts`, declared(route) + text.join(''));
    }),
  },
  nitro: {
    packages: ['nuxt'],
    files: eachRoute((route) =>
      merged(
        route.answers.map(({ method, work }) =>
          file(
            `server/${folders(route)}.${method}.ts`,
            `import { defineEventHandler } from 'h3';\nfunction ${work}() {}\nexport default defineEventHandler(async () => {\n  ${work}();\n});\n`,
          ),
        ),
      ),
    ),
  },
  astro: {
    packages: ['astro'],
    files: eachRoute((route) => file(`src/pages/${folders(route)}.ts`, byMethod(route))),
  },
  medusa: {
    packages: ['@medusajs/framework'],
    files: eachRoute((route) => file(`src/api/${folders(route)}/route.ts`, byMethod(route))),
  },
  solid: {
    packages: ['@solidjs/start'],
    files: eachRoute((route) => file(`src/routes/${folders(route)}.ts`, byMethod(route))),
  },
  express: {
    packages: ['express'],
    isWritten: true,
    files: (routes) => {
      const lines = routes.flatMap(({ parts, answers, style }) =>
        answers.map(({ method, work }) => {
          const path = writtenPath(parts, style % 2);
          return [
            `router.${method}('${path}', () => ${work}());`,
            `router.${method}('${path}', checked, async () => {\n  ${work}();\n});`,
            `router.${method}('${path}', ${work});`,
            `router.${method}('${path}', checked(${work}));`,
          ][style % 4]!;
        }),
      );
      const imports = "import { Router } from 'express';\nimport { checked } from 'checks';\n";
      const all = `${lines.join('\n')}\n`;
      // Many programs have a function that gets the router.
      const text =
        routes[0]!.style < 6
          ? `const router = Router();\n${all}export { router };\n`
          : `export function register(router: Router) {\n${all}}\n`;
      return file('src/server.ts', `${imports}${routes.map(declared).join('')}${text}`);
    },
  },
  nest: {
    packages: ['@nestjs/common'],
    isWritten: true,
    files: (routes) => {
      const firsts = [...new Set(routes.map(({ parts }) => parts[1]!.word))];
      return merged(
        firsts.map((first) => {
          const own = routes.filter(({ parts }) => parts[1]!.word === first);
          const methods = own.flatMap(({ parts, answers }) =>
            answers.map(({ method, work }) => {
              const path = parts.length > 2 ? `'${writtenPath(parts, 2).slice(1)}'` : '';
              return `  @${method.replace(/^./, (one) => one.toUpperCase())}(${path})\n  on${work}() {\n    return ${work}();\n  }\n`;
            }),
          );
          const imports = "import { Controller, Delete, Get, Patch, Post } from '@nestjs/common';\n";
          return file(
            `src/${first}.controller.ts`,
            `${imports}${own.map(declared).join('')}@Controller('${first}')\nexport class Controls {\n${methods.join('')}}\n`,
          );
        }),
      );
    },
  },
};

/** The package.json of a program that uses a framework. */
export const manifest = ({ packages }: Server): string =>
  JSON.stringify({
    name: 'example',
    type: 'module',
    dependencies: Object.fromEntries(packages.map((name) => [name, '1.0.0'])),
  });
