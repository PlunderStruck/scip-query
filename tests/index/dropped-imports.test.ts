import fc from 'fast-check';
import ts from 'typescript';
import { expect, test } from 'vitest';
import type { ScipDatabase } from '../../src/storage/db.js';
import { projectImports } from '../../src/storage/file-imports.js';
import { fileOccurrences } from '../../src/storage/scip-occurrences.js';
import { type Files, withProject } from '../support/project.js';

const LIBRARY = `export class Klass { one = 1; static made() { return new Klass(); } }
export const value: any = 1;
export interface Shape { one: number }
export type Kind = 'a' | 'b';
export enum Level { low, high }
export namespace Space { export const inside = 1; export interface Inner { two: number } }
export default function work() {}
`;
const EXPORTS = ['Klass', 'value', 'Shape', 'Kind', 'Level', 'Space'];

/** Lines that use a name, `$`, where the code runs, where only types are, or that mean something else by it. */
const USES = [
  ...['void $;', '$.made();', 'new $();', '`${$}`;', '[$];', '({ $ });', '({ [$]: 1 });', '($ as any);', '$!;'],
  ...['export { $ as out# };', 'export class A# extends $ {}', 'enum B# { a = $ }', 'for (const one of $) ;'],
  ...['function c#(one = $) {}', '($ satisfies object);', '@$ class D# {}', 'const { [$]: e# } = {} as any;'],
  ...['import F# = $.inside; void F#;', 'class G# { [$] = 1; }', 'typeof $;', 'class H# { @$ one: number = 1; }'],
  ...['let i#: $;', 'type J# = $;', 'type K# = typeof $;', 'interface L# extends $ {}', 'class M# implements $ {}'],
  ...['let n# = null as $;', 'let o#: $.Inner;', 'function p#(one: any): one is $ { return true; }'],
  ...['new Map<$, $>();', 'declare const q#: $;', 'declare class R# extends $ {}', 'export type { $ as S# };'],
  ...[
    "type T# = $['one'];",
    'type U# = { [$]: 1 };',
    'declare class V# { [$]: 1 }',
    'abstract class W# { abstract x: $; }',
  ],
  ...[
    'type X# = typeof $.inside;',
    'let y# = <$>null;',
    'function z#(this: $, ...rest: $[]) {}',
    'interface AA# { [$]: 1 }',
  ],
  ...['{ const $ = 1; void $; }', 'function ab#($: number) { return $; }', 'void function $() { return $; };'],
  ...["void '$';", '({ $: 1 });', 'value#.$;', '$: for (;;) break $;', 'type AC#<$> = $;'],
];
const MARKUP = [
  '<$ />;',
  '<$.Inner one="1" />;',
  '<div {...$} />;',
  '<div>{$}</div>;',
  '<$>text</$>;',
  '<div $="1" />;',
];

const IN_SCRIPTS = /^(?:void \$|\$\.made|new \$|\[\$\])/;

interface Brought {
  how: 'names' | 'default' | 'namespace' | 'default and names' | 'nothing' | 'empty' | 'require';
  names: { name: string; alias: boolean; isType: boolean }[];
  isType: boolean;
}

const brought: fc.Arbitrary<Brought> = fc.record({
  how: fc.constantFrom('names', 'names', 'default', 'namespace', 'default and names', 'nothing', 'empty', 'require'),
  names: fc.uniqueArray(
    fc.record({ name: fc.constantFrom(...EXPORTS), alias: fc.boolean(), isType: fc.nat(4).map((one) => one === 0) }),
    { minLength: 1, maxLength: 3, selector: ({ name }) => name },
  ),
  isType: fc.nat(6).map((one) => one === 0),
});

const plans = fc.record({
  imports: fc.array(brought, { minLength: 1, maxLength: 5 }),
  uses: fc.array(fc.record({ line: fc.nat(999), name: fc.nat(99) }), { maxLength: 6 }),
  extension: fc.constantFrom('ts', 'ts', 'tsx', 'tsx', 'mts', 'js'),
  keeps: fc.constantFrom(undefined, undefined, undefined, 'verbatimModuleSyntax', 'emitDecoratorMetadata'),
});

/** One import and the names it gives the file. */
function written({ how, names, isType }: Brought, at: number, isScript: boolean): { text: string; known: string[] } {
  const from = `'./lib${at}'`;
  const own = names.map((one) => ({ ...one, isType: one.isType && !isType && !isScript, known: `${one.name}${at}` }));
  const list = own.map(({ name, isType: only, known }) => `${only ? 'type ' : ''}${name} as ${known}`).join(', ');
  const word = isType && !isScript ? 'import type' : 'import';
  const known = own.map((one) => one.known);
  switch (how) {
    case 'names':
      return { text: `${word} { ${list} } from ${from};`, known };
    case 'default':
      return { text: `${word} work${at} from ${from};`, known: [`work${at}`] };
    case 'namespace':
      return { text: `${word} * as all${at} from ${from};`, known: [`all${at}`] };
    case 'default and names':
      return { text: `import work${at}, { ${list} } from ${from};`, known: [`work${at}`, ...known] };
    case 'nothing':
      return { text: `import ${from};`, known: [] };
    case 'empty':
      return { text: `import {} from ${from};`, known: [] };
    case 'require':
      return isScript
        ? { text: `import * as all${at} from ${from};`, known: [`all${at}`] }
        : { text: `import all${at} = require(${from});`, known: [`all${at}`] };
  }
}

const COMPILED: ts.CompilerOptions = {
  module: ts.ModuleKind.ESNext,
  target: ts.ScriptTarget.ESNext,
  jsx: ts.JsxEmit.Preserve,
  experimentalDecorators: true,
};

/** The modules that code still imports once the compiler has written it. */
function leftBy(options: ts.CompilerOptions, file: string, text: string): string[] {
  const { outputText } = ts.transpileModule(text, { fileName: file, compilerOptions: options });
  return ts
    .createSourceFile('left.jsx', outputText, ts.ScriptTarget.ESNext, false, ts.ScriptKind.JSX)
    .statements.flatMap((one) =>
      ts.isImportDeclaration(one) && ts.isStringLiteral(one.moduleSpecifier) ? one.moduleSpecifier.text : [],
    )
    .sort();
}

function linesFor(extension: string, name: string): string[] {
  if (name === '') return [];
  // Between angle brackets, small letters name an element of the page.
  const markup = MARKUP.filter((line) => /^[A-Z]/.test(name) || (!line.startsWith('<$>') && !line.startsWith('<$ ')));
  const uses = extension.endsWith('x') ? [...USES.filter((line) => !line.includes('<$>null')), ...markup] : USES;
  return uses.filter((line) => extension !== 'js' || IN_SCRIPTS.test(line)).map((line) => line.replaceAll('$', name));
}

/** Parts of the compiler that its types keep quiet about. */
const { getTouchingPropertyName, isPartOfTypeNode, isPartOfTypeQuery } = ts as unknown as {
  getTouchingPropertyName(source: ts.SourceFile, position: number): ts.Node;
  isPartOfTypeNode(node: ts.Node): boolean;
  isPartOfTypeQuery(node: ts.Node): boolean;
};

/** Whether the compiler takes a name for a part of a type, also as `[name]: …` in one. */
function isInType(source: ts.SourceFile, line: number, character: number): boolean {
  let node = getTouchingPropertyName(source, source.getPositionOfLineAndCharacter(line, character));
  while (ts.isQualifiedName(node.parent) || ts.isPropertyAccessExpression(node.parent)) node = node.parent;
  const isKey = ts.isComputedPropertyName(node.parent) && ts.isTypeElement(node.parent.parent);
  return isKey || isPartOfTypeNode(node) || isPartOfTypeQuery(node);
}

/** Uses of names that others declare, apart from where a file only passes them on. */
function checkForms(db: ScipDatabase, file: string, text: string): void {
  const kind = file.endsWith('x') ? ts.ScriptKind.TSX : file.endsWith('.js') ? ts.ScriptKind.JSX : ts.ScriptKind.TS;
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.ESNext, true, kind);
  for (const { form, symbol, startLine, startChar } of fileOccurrences(db, file)!) {
    if (!form || ['import', 'export', 'qualifier'].includes(form) || symbol.endsWith('/')) continue;
    const where = `${file}:${startLine + 1}:${startChar + 1} in\n${text}`;
    expect(form === 'type', where).toBe(isInType(source, startLine, startChar));
  }
}

test('imports that the TypeScript compiler drops count as imports of types only, and names in types as types', async () => {
  await fc.assert(
    fc.asyncProperty(plans, async ({ imports, uses, extension, keeps }) => {
      const isScript = extension === 'js';
      const all = imports.map((one, at) => written(one, at, isScript));
      const known = all.flatMap((one) => one.known);
      const used = uses.flatMap(({ line, name }, at) => {
        const lines = linesFor(extension, known[name % known.length] ?? '');
        return lines.length > 0 ? [lines[line % lines.length]!.replaceAll('#', `${at}`)] : [];
      });
      const text = [...all.map((one) => one.text), ...used, 'export {};', ''].join('\n');
      const file = `src/user.${extension}`;
      const options = {
        module: 'esnext',
        target: 'esnext',
        jsx: 'preserve',
        moduleResolution: 'bundler',
        allowJs: true,
        experimentalDecorators: true,
        ...(keeps ? { [keeps]: true } : {}),
      };
      const files: Files = {
        'tsconfig.json': JSON.stringify({ compilerOptions: options }),
        ...Object.fromEntries(imports.map((_, at) => [`src/lib${at}.ts`, LIBRARY])),
        [file]: text,
      };
      await withProject(files, (db) => {
        checkForms(db, file, text);
        const own = projectImports(db).filter((one) => one.file === file && one.form === 'import');
        const found = own
          .filter(({ typesOnly }) => !typesOnly)
          .map(({ specifier }) => specifier)
          .sort();
        if (isScript) {
          expect(found, text).toEqual(imports.map((_, at) => `./lib${at}`));
          return;
        }
        const kept = leftBy({ ...COMPILED, ...(keeps ? { [keeps]: true } : {}) }, file, text);
        // Decorators can need the types beside them when the program runs, and which ones is not worked out.
        if (keeps === 'emitDecoratorMetadata') expect(found, text).toEqual(expect.arrayContaining(kept));
        else expect(found, text).toEqual(kept);
      });
    }),
  );
});
