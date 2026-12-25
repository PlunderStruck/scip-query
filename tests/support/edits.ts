import { posix } from 'node:path';
import fc from 'fast-check';
import type { Files } from './project.js';

/** One thing somebody does to a project between two looks at it. */
export interface Edit {
  how: (typeof KINDS)[number];
  /** Which file, which other file or place, and which of the ways to do it. */
  file: number;
  other: number;
  way: number;
}

const KINDS = [
  'add a private function',
  'add a private function',
  'write above',
  'add an export',
  'rename a word',
  'delete a line',
  'repeat a line',
  'borrow a line',
  'replace everything',
  'swap two files',
  'move',
  'remove',
  'create',
  'save again',
  'undo',
  'speak to everyone',
  'import data',
  'import a picture',
  'bring or take what is imported',
  'import a package',
  'load late',
  'configure',
  'declare a module',
  'answer requests',
  'give it a member',
] as const;

export const edits: fc.Arbitrary<Edit> = fc.record({
  how: fc.constantFrom(...KINDS),
  file: fc.nat(9_999),
  other: fc.nat(9_999),
  way: fc.nat(9_999),
});

const CONFIGS = [
  {},
  { baseUrl: './src' },
  { paths: { '~/*': ['./src/*'] } },
  { allowJs: false },
  { resolveJsonModule: true },
  { lib: ['es2020'] },
  { moduleResolution: 'node10' },
  { strict: false },
];

/** Files the index lists only once something imports them. The last is one git ignores. */
const PICTURES = [
  ['.svg', '<svg />\n'],
  ['.css', '.a {}\n'],
  ['.gen.ts', 'export default 1;\n'],
] as const;

const oneOf = <T>(from: readonly T[], at: number): T | undefined => from[at % Math.max(from.length, 1)];

/**
 * The files after an edit. `spare` is where new contents come from, and
 * `original` what an undone file goes back to.
 */
export function edited(
  files: Files,
  { how, file, other, way }: Edit,
  { spare, original }: { spare: Files; original: Files },
): Files {
  const sources = Object.keys(files).filter((path) => path.startsWith('src/'));
  const path = oneOf(sources, file);
  if (path === undefined) return { ...files, 'src/again.ts': 'export const again = 1;\n' };
  const text = files[path]!;
  const lines = text.split('\n');
  const typed = /\.tsx?$/.test(path);
  const common = path.endsWith('.cjs');
  const wording = `${way % 5}`;
  const withText = (now: string): Files => ({ ...files, [path]: now });
  const without = (gone: string): Files => Object.fromEntries(Object.entries(files).filter(([kept]) => kept !== gone));

  switch (how) {
    case 'add a private function':
      return withText(
        `${text}\nfunction hidden${wording}(text${typed ? ': string' : ''}) {\n  return text.trim();\n}\nvoid hidden${wording};\n`,
      );
    case 'write above':
      return withText(`${'// Moved down.\n'.repeat((way % 3) + 1)}${text}`);
    case 'add an export':
      return withText(
        common
          ? `${text}\nexports.shown${wording} = function () {\n  return 1;\n};\n`
          : `${text}\nexport const shown${wording} = () => 1;\n`,
      );
    case 'rename a word': {
      const word = oneOf(text.match(/\b[A-Za-z_]\w{2,}\b/g) ?? [], other);
      return word ? withText(text.replaceAll(new RegExp(`\\b${word}\\b`, 'g'), `${word}${wording}`)) : files;
    }
    case 'delete a line':
      return withText(lines.filter((_, at) => at !== other % lines.length).join('\n'));
    case 'repeat a line':
      return withText(lines.flatMap((line, at) => (at === other % lines.length ? [line, line] : [line])).join('\n'));
    case 'borrow a line': {
      const line = oneOf(files[oneOf(sources, other)!]!.split('\n'), way);
      return withText([line, ...lines].join('\n'));
    }
    case 'replace everything':
      return withText(oneOf(Object.values(spare), other) ?? '');
    case 'swap two files': {
      const second = oneOf(sources, other)!;
      return { ...files, [path]: files[second]!, [second]: text };
    }
    case 'move': {
      const { dir, name, ext } = posix.parse(path);
      const to = [
        `${dir}/${name}Moved${ext}`,
        `${dir}/${name}/index${ext}`,
        `${dir}/deeper/${name}${ext}`,
        `${dir}/${name}${ext === '.ts' ? '.tsx' : '.ts'}`,
        `${dir}/${name}.d.ts`,
        `${dir}/${name}.js`,
      ][way % 6]!;
      return { ...without(path), [to]: text };
    }
    case 'remove':
      return without(path);
    case 'create': {
      const [name, content] = oneOf(Object.entries({ ...original, ...spare }), other)!;
      return { ...files, [name]: content };
    }
    case 'save again':
      return withText(text);
    case 'undo': {
      const gone = Object.keys(original).filter((kept) => !(kept in files));
      const back = oneOf(gone.length && way % 4 ? gone : Object.keys(original), other)!;
      return { ...files, [back]: original[back]! };
    }
    case 'speak to everyone':
      return withText(
        [
          `${text}\ndeclare global {\n  interface Wide${wording} {\n    at: string;\n  }\n  const wide${wording}: Wide${wording};\n}\n`,
          `${text}\nexport const heard${wording} = wide${wording}.at;\n`,
          `interface Wide${wording} {\n  from: number;\n}\ndeclare const wide${wording}: Wide${wording};\n`,
        ][other % 3]!,
      );
    case 'import data': {
      const data = `src/data${wording}.json`;
      const from = posix.relative(posix.dirname(path), data).replace(/^(?!\.)/, './');
      return {
        ...withText(`import data${wording} from '${from}';\nvoid data${wording}.size;\n${text}`),
        ...(other % 3 ? { [data]: `{ "size": ${other % 7}, "deep": { "id": 1 } }\n` } : {}),
      };
    }
    case 'import a picture': {
      const [ending, content] = oneOf(PICTURES, way)!;
      const picture = `src/picture${wording}${ending}`;
      const from = posix.relative(posix.dirname(path), picture).replace(/^(?!\.)/, './');
      return {
        ...withText(
          `import picture${wording} from '${from}${other % 5 ? '' : '?raw'}';\nvoid picture${wording};\n${text}`,
        ),
        ...(other % 3 ? { [picture]: content } : {}),
      };
    }
    case 'bring or take what is imported': {
      const imported = Object.values(files).flatMap((source) =>
        [...source.matchAll(/'[./]*\/((?:data|picture)\d\.[\w.]+)/g)].map(([, name]) => `src/${name}`),
      );
      const target = oneOf(imported, other);
      if (target === undefined) return files;
      return target in files
        ? without(target)
        : { ...files, [target]: target.endsWith('.json') ? '{ "size": 1 }\n' : oneOf(PICTURES, way)![1] };
    }
    case 'import a package':
      return withText(
        `import { join${wording} } from '${oneOf(['node:path', 'nowhere', '@some/where'], other)}';\n${text}`,
      );
    case 'load late': {
      const second = oneOf(sources, other)!;
      const from = posix
        .relative(posix.dirname(path), second)
        .replace(/^(?!\.)/, './')
        .replace(/\.tsx?$/, way % 2 ? '' : '.js');
      const load = [`import('${from}')`, `require('${from}')`, `'${from}'`, `import.meta.glob('${from}')`][way % 4];
      return withText(`${text}\nexport const late${wording} = () => ${load};\n`);
    }
    case 'configure': {
      const before = JSON.parse(original['tsconfig.json']!) as { compilerOptions: object };
      const compilerOptions = { ...before.compilerOptions, ...oneOf(CONFIGS, way) };
      return { ...files, 'tsconfig.json': JSON.stringify({ ...before, compilerOptions }) };
    }
    case 'give it a member': {
      const names = [...text.matchAll(/^\s*(?:export )?(?:async )?(?:function|class|const|import) \W*(\w+)/gm)];
      const name = oneOf(names, other)?.[1] ?? 'exports';
      const member = [`${name}.added${wording}`, `${name}.prototype.added${wording}`, `${name}.prototype.load`][
        way % 3
      ]!;
      return withText(`${text}\n${member} = function () {\n  return this;\n};\n`);
    }
    case 'answer requests': {
      const from = posix.relative(posix.dirname(path), 'src/paths').replace(/^(?!\.)/, './');
      const said = oneOf(['Path.First', 'PATH', '{ path: PATH }'], way);
      return {
        ...withText(
          `import { Path, PATH } from '${from}';\nconst Get${wording} = (_${typed ? '?: unknown' : ''}) => () => {};\nclass Answers${wording} {\n  @Get${wording}(${said})\n  find() {}\n}\n${text}`,
        ),
        // Files that name these texts already say something else from now on.
        'src/paths.ts': `export const PATH = '/${other % 3}';\nexport enum Path {\n  First = 'first${other % 4}',\n}\n`,
      };
    }
    case 'declare a module':
      return {
        ...files,
        [`src/modules${wording}.d.ts`]: `declare module '${oneOf(['nowhere', '@some/where', '*.svg'], other)}' {\n  export const join${wording}: { of: string };\n}\n`,
      };
  }
}
