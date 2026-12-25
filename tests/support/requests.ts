import type { Files } from './project.js';
import type { Method } from './servers.js';

/** One place in the code that asks for a path. */
export interface Asking {
  /** Of the function that asks, and of nothing else. */
  name: string;
  /** As the code writes it between backticks, such as `/api/members/${id}`. */
  path: string;
  method: Method;
}

/** A way to write that. */
export interface Form {
  /** What a file has for it, but for what `shared` puts into another one. */
  code: (asking: Asking) => string;
  /** Constants that stand in a file of their own. */
  shared?: (asking: Asking) => string;
  /** What anybody who reads it knows of the method: that of the request, or one that nobody says. `any` where nothing says. */
  method?: 'any' | 'get';
  /** Only for paths without anything put in, for those that end in it, or for those with a method that is not said. */
  takes?: 'whole' | 'open end';
}

export const GIVEN = '(id: string, key: string, slug: string, part: string, last: string)';
export const PASSED = '(id, key, slug, part, last)';
const ENDS_OPEN = /^(.*)\$\{(\w+)\}$/;

export const text = (path: string): string => (path.includes('${') ? `\`${path}\`` : `'${path}'`);
export const asks = (name: string, body: string): string => `export function ${name}${GIVEN} {\n  return ${body};\n}\n`;
const init = (method: Method): string => `{ method: '${method.toUpperCase()}' }`;
export const upper = (name: string): string => name.toUpperCase();

export const FORMS: Readonly<Record<string, Form>> = {
  fetch: { code: ({ name, path, method }) => asks(name, `fetch(${text(path)}, ${init(method)})`) },
  'fetch that says no method': { method: 'get', code: ({ name, path }) => asks(name, `fetch(${text(path)})`) },
  client: { code: ({ name, path, method }) => asks(name, `client.${method}(${text(path)}, { retry: 1 })`) },
  'typed client': { code: ({ name, path, method }) => asks(name, `client.${method}<string[]>(${text(path)})`) },
  'client that knows the beginning': {
    code: ({ name, path, method }) => asks(name, `client.${method}(${text(path.replace('/api', ''))})`),
  },
  sum: {
    takes: 'open end',
    code: ({ name, path, method }) => {
      const [, before, put] = ENDS_OPEN.exec(path)!;
      return asks(name, `fetch(${text(before!)} + encodeURIComponent(${put}), ${init(method)})`);
    },
  },
  'server from the outside': {
    code: ({ name, path, method }) =>
      `const ${upper(name)} = process.env.SERVER;\n${asks(name, `fetch(\`\${${upper(name)}}${path}\`, ${init(method)})`)}`,
  },
  'server here': {
    code: ({ name, path, method }) => asks(name, `fetch(\`http://localhost:3000${path}\`, ${init(method)})`),
  },
  'long query': {
    method: 'get',
    code: ({ name, path }) =>
      asks(
        name,
        `fetch(\`${path}?first=\${id}&second=\${key}&third=\${slug}&fourth=\${part}&fifth=\${last}&sixth=\${encodeURIComponent(id ?? '')}&seventh=7\`)`,
      ),
  },
  'query put in': {
    method: 'get',
    code: ({ name, path }) => asks(name, `fetch(\`${path}\${key ? \`?key=\${key}\` : ''}\`)`),
  },
  constant: {
    takes: 'whole',
    code: ({ name, path, method }) =>
      `const ${upper(name)} = '${path}';\n${asks(name, `fetch(${upper(name)}, ${init(method)})`)}`,
  },
  'constant of another file': {
    takes: 'whole',
    shared: ({ name, path }) => `export const ${upper(name)} = '${path}';\n`,
    code: ({ name, method }) =>
      `import { ${upper(name)} } from './paths';\n${asks(name, `fetch(${upper(name)}, ${init(method)})`)}`,
  },
  'constant made of another': {
    takes: 'whole',
    shared: ({ name }) => `export const ${upper(name)}_BASE = '/api';\n`,
    code: ({ name, path, method }) =>
      `import { ${upper(name)}_BASE } from './paths';\nconst ${upper(name)} = \`\${${upper(name)}_BASE}${path.replace('/api', '')}\`;\n${asks(name, `client.${method}(${upper(name)})`)}`,
  },
  'text after a constant': {
    shared: ({ name }) => `export const ${upper(name)} = '/api';\n`,
    code: ({ name, path, method }) =>
      `import { ${upper(name)} } from './paths';\n${asks(name, `client.${method}(\`\${${upper(name)}}${path.replace('/api', '')}\`)`)}`,
  },
  'key of an object': {
    takes: 'whole',
    shared: ({ name, path }) => `export const ${upper(name)} = { other: 1, path: '${path}' } as const;\n`,
    code: ({ name, method }) =>
      `import { ${upper(name)} } from './paths';\n${asks(name, `fetch(${upper(name)}.path, ${init(method)})`)}`,
  },
  'member of an enum': {
    takes: 'whole',
    shared: ({ name, path }) => `export enum ${upper(name)} {\n  Path = '${path}',\n}\n`,
    code: ({ name, method }) =>
      `import { ${upper(name)} } from './paths';\n${asks(name, `client.${method}(${upper(name)}.Path)`)}`,
  },
  'any key of an object': {
    takes: 'whole',
    method: 'any',
    code: ({ name, path }) =>
      `const ${upper(name)}: Record<string, string> = { one: '${path}' };\n${asks(name, `fetch(${upper(name)}[key])`)}`,
  },
  helper: {
    method: 'any',
    code: ({ name, path }) =>
      `const pathOf${name} = ${GIVEN} => ${text(path)};\n${asks(name, `fetch(pathOf${name}${PASSED})`)}`,
  },
  'helper with a body': {
    method: 'any',
    code: ({ name, path }) =>
      `function pathOf${name}${GIVEN}: string {\n  if (!id) return '/';\n  return ${text(path)};\n}\n${asks(name, `fetch(pathOf${name}${PASSED})`)}`,
  },
  condition: {
    code: ({ name, path, method }) => asks(name, `fetch(id ? ${text(path)} : '/api/none', ${init(method)})`),
  },
  'object with a url': {
    code: ({ name, path, method }) => asks(name, `request({ url: ${text(path)}, method: '${method}' })`),
  },
  'object with a path': {
    code: ({ name, path, method }) => asks(name, `useThing({ path: ${text(path)}, init: ${init(method)} })`),
  },
  'later argument': {
    code: ({ name, path, method }) => asks(name, `send({ id }, '${method.toUpperCase()}', ${text(path)})`),
  },
  'reader with a schema': { method: 'any', code: ({ name, path }) => asks(name, `read(${text(path)}, schema)`) },
  'hook with a function': { method: 'get', code: ({ name, path }) => asks(name, `useSWR(${text(path)}, load)`) },
  'variable first': {
    method: 'any',
    code: ({ name, path }) =>
      `export async function ${name}${GIVEN} {\n  const address = id ? ${text(path)} : '';\n  return fetch(address);\n}\n`,
  },
};

/** Code that has a path in it and asks for nothing. */
export const IDLE: Readonly<Record<string, (path: string) => string>> = {
  message: (path) => `console.log(${text(path)})`,
  beginning: (path) => `slug.startsWith(${text(path)})`,
  comparison: (path) => `slug === ${text(path)}`,
  'server of somebody else': (path) => `fetch(\`https://other.dev${path}\`)`,
  'client of somebody else': (path) => `request({ baseURL: 'https://other.dev', url: ${text(path)}, method: 'get' })`,
  file: (path) => `readFileSync(${text(path)})`,
  comment: (path) => `/* ${path.replace('*', '')} */ id`,
  type: (path) => `slug as ${text(path.replace(/\$\{\w+\}/g, '7'))}`,
  'long list': (path) => {
    const others = Array.from({ length: 25 }, (_, at) => `'/api/other${at}/one'`);
    return `[${[text(path), ...others].join(', ')}].includes(slug)`;
  },
};

const HEAD =
  "import { client, load, read, request, schema, send, useSWR, useThing } from 'client';\nimport { Link, navigate, redirect, router } from 'router';\n";

/** The file of some code that asks for paths, or has them for something else. */
export function client(
  asking: readonly { form: Form; asking: Asking }[],
  idle: readonly { form: string; name: string; path: string }[],
): Files {
  const shared = asking.map((one) => one.form.shared?.(one.asking) ?? '').join('');
  return {
    'src/client.tsx': [
      HEAD,
      ...asking.map((one) => one.form.code(one.asking)),
      ...idle.map(({ form, name, path }) => asks(name, IDLE[form]!(path))),
    ].join('\n'),
    ...(shared ? { 'src/paths.ts': shared } : {}),
  };
}

/** Whether a form can be used for a path. */
export const canTake = ({ takes }: Form, path: string): boolean =>
  takes === undefined || (takes === 'whole' ? !path.includes('${') : ENDS_OPEN.test(path));
