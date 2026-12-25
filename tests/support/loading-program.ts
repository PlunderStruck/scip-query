import fc from 'fast-check';
import type { Files } from './project.js';

/**
 * Random programs for Node.js that load most of their modules without an `import … from`: over a path put together
 * from parts, all files of a folder, a list of names, in a process of their own. What the modules declare may do
 * something when it is made, may only be there, or may be needed by others. Whatever happens is printed, so whether some
 * code could go is a matter of running the program without it.
 */
export interface LoadingProgram {
  [fc.toStringMethod]: () => string;
  files: Files;
  /** Files that nothing loads. Someone may still run them. */
  alone: readonly string[];
  /** Those of them that offer something and do nothing. */
  idle: readonly string[];
  /** Declarations nothing needs and that do nothing, in files that nobody can see all exports of. */
  spare: readonly { file: string; name: string }[];
}

export const START = 'src/main.js';

interface Declaration {
  name: string;
  exported: boolean;
  /** Whether making it prints something. */
  runs: boolean;
  /** How others use it, with `it` for its name. */
  use: string;
  text: string;
}

interface Module {
  file: string;
  folder: string;
  name: string;
  declarations: Declaration[];
  /** What it prints when it loads. */
  greets: string | null;
  imports: Map<string, string[]>;
  uses: string[];
}

type Format = 'module' | 'commonjs';

/** Ways to make something. `$` stands for its name. */
const QUIET: readonly { text: string; use: string }[] = [
  { text: 'function $() {\n  return 1;\n}', use: 'it()' },
  { text: 'const $ = () => say("$ called");', use: 'it()' },
  { text: 'const $ = { a: 1, b: [2, 3], c: () => say("$") };', use: 'it.c()' },
  { text: 'const $ = Object.freeze({ a: [1].concat(2) });', use: 'it.a' },
  { text: 'const $ = new Map([["a", 1]]);', use: 'it.get("a")' },
  { text: 'const $ = /x/.test("x") ? 1 : 2;', use: 'it' },
  { text: 'const $ = [1, 2].map((one) => one * 2);', use: 'it.length' },
  { text: 'class $ {\n  run() {\n    return 2;\n  }\n}', use: 'new it().run()' },
  { text: 'class $ {\n  static first = 1;\n  constructor() {\n    say("new $");\n  }\n}', use: 'new it()' },
];
const LOUD: readonly { text: string; use: string }[] = [
  { text: 'const $ = say("made $");', use: 'it' },
  { text: 'const $ = { a: [say("made $")] };', use: 'it.a' },
  { text: 'const $ = new Loud("$");', use: 'it.of' },
  { text: 'const $ = [1].map(() => say("made $"));', use: 'it.length' },
  { text: 'const $ = Array.from({ length: 1 }, () => say("made $"));', use: 'it.length' },
  { text: 'const $ = (() => {\n  say("made $");\n  return 3;\n})();', use: 'it' },
  { text: 'const $ = `${say("made $")}`;', use: 'it' },
  { text: 'const $ = tagged`made $`;', use: 'it' },
  { text: 'class $ {\n  static made = say("made $");\n}', use: 'new it()' },
  { text: 'class $ {\n  static {\n    say("made $");\n  }\n}', use: 'new it()' },
  { text: 'class $ extends below("made $") {}', use: 'new it()' },
  { text: 'class $ {\n  [say("made $")]() {}\n}', use: 'new it()' },
];
/** Ways to say something when a file loads. */
const GREETINGS = [
  'say($);',
  'void say($);',
  '!say($);',
  'typeof say($);',
  'let greeting;\ngreeting = say($);',
  "say($) === '';",
  "'a' in { a: say($) };",
  'if (say) say($);',
  'if (say) {\n  void say($);\n}',
  'say && say($);',
  'for (const one of [$]) say(one);',
  '(() => say($))();',
];
const KIT = {
  names: ['say', 'Loud', 'tagged', 'below'],
  text: `function say(text) {
  console.log(text);
  return text;
}
class Loud {
  constructor(of) {
    this.of = say(of);
  }
}
const tagged = (parts) => say(parts[0]);
const below = (text) => {
  say(text);
  return Object;
};
`,
};
const LOAD_ALL = 'src/load-all.js';
const FOLDERS = ['parts', 'plugins', 'jobs', 'views'];

export const loadingPrograms: fc.Arbitrary<LoadingProgram> = fc
  .tuple(
    fc.constantFrom<Format>('module', 'commonjs'),
    fc.array(fc.nat(9_999), { minLength: 30, maxLength: 300, size: 'max' }),
  )
  .map(([format, choices]) => new Writer(format, choices).program());

/** Turns a list of numbers into a program. When the list runs out everything is the first option, which is the simplest. */
class Writer {
  #at = 0;
  #names = 0;
  readonly #modules: Module[] = [];
  readonly #main: string[] = [];
  readonly #mainImports = new Map<string, string[]>();
  /** Files that load those around them, with their lines. */
  readonly #loaders = new Map<string, string[]>();
  readonly #idle = new Set<string>();
  /** Files in a folder below one that something lists. */
  readonly #overlooked = new Set<string>();
  /** Modules of which only the names that some code writes down can be used. */
  readonly #closed = new Set<Module>();

  constructor(
    readonly format: Format,
    readonly choices: readonly number[],
  ) {}

  #choose(options: number): number {
    return (this.choices[this.#at++] ?? 0) % options;
  }

  #one<T>(options: readonly T[]): T {
    return options[this.#choose(options.length)]!;
  }

  program(): LoadingProgram {
    const folders = FOLDERS.slice(0, 1 + this.#choose(FOLDERS.length));
    const byFolder = folders.map((folder) =>
      Array.from({ length: 1 + this.#choose(3) }, () => this.#module(`src/${folder}`)),
    );
    for (const modules of byFolder) this.#load(modules);
    const uses = [
      ...this.#modules.flatMap((one) => one.uses),
      ...this.#main,
      ...[...this.#loaders.values()].flat(),
    ].join('\n');
    // Whoever loads something by a path may ask it for `run`.
    const needed = new Set(['run', ...(uses.match(/\w+/g) ?? [])]);
    const files = {
      'package.json': JSON.stringify({ name: 'example', type: this.format, scripts: { start: `node ${START}` } }),
      'src/kit.js': `${KIT.text}${this.#exporting(KIT.names)}`,
      ...Object.fromEntries(this.#modules.map((one) => [one.file, this.#moduleText(one)])),
      ...Object.fromEntries(
        [...this.#loaders].map(([file, lines]) => [file, this.#loaderText(file, lines, new Map())]),
      ),
      ...(this.#mainImports.has(LOAD_ALL) ? { [LOAD_ALL]: this.#loadAllText() } : {}),
      [START]: this.#loaderText(START, [...this.#main, "console.log('end');"], this.#mainImports),
    };
    return {
      [fc.toStringMethod]: () =>
        Object.entries(files)
          .map(([path, text]) => `\n// ${path}\n${text}`)
          .join(''),
      files,
      alone: [...this.#idle, ...this.#overlooked],
      idle: this.#modules
        .filter(({ file, greets, uses }) => this.#idle.has(file) && !greets && uses.length === 0)
        .filter(({ declarations }) => declarations.some(({ exported }) => exported))
        .filter(({ declarations }) => !declarations.some(({ runs }) => runs))
        .map(({ file }) => file),
      spare: this.#modules
        .filter(({ file }) => !this.#idle.has(file) && !this.#overlooked.has(file))
        .flatMap((one) =>
          one.declarations
            .filter(({ name, exported, runs }) => !runs && !needed.has(name) && (!exported || this.#closed.has(one)))
            .map(({ name }) => ({ file: one.file, name })),
        ),
    };
  }

  #module(folder: string): Module {
    const name = `m${this.#modules.length}`;
    const isIndex = this.#choose(6) === 5;
    const declarations = Array.from({ length: 1 + this.#choose(4) }, (_, at): Declaration => {
      const runs = this.#choose(3) === 2;
      const { text, use } = this.#one(runs ? LOUD : QUIET);
      // Some names mean something to whoever loads the module.
      const own = at === 0 && this.#choose(3) === 2 ? 'run' : `d${this.#names++}`;
      return { name: own, exported: this.#choose(4) !== 3, runs, use, text: text.replaceAll('$', () => own) };
    });
    const made: Module = {
      file: isIndex ? `${folder}/${name}/index.js` : `${folder}/${name}.js`,
      folder,
      name: isIndex ? `${name}/index` : name,
      declarations,
      greets: this.#choose(4) === 3 ? this.#one(GREETINGS) : null,
      imports: new Map(),
      uses: [],
    };
    for (const { name: own, use } of declarations)
      if (this.#choose(5) === 4) made.uses.push(`export_later(() => ${use.replaceAll(/\bit\b/g, own)});`);
    // Modules use what earlier ones offer.
    for (const other of this.#modules) {
      if (this.#choose(5) !== 4) continue;
      const found = other.declarations.filter(({ exported, name: own }) => exported && own !== 'run');
      if (found.length === 0) continue;
      const { name: wanted, use } = this.#one(found);
      made.imports.set(other.file, [wanted]);
      made.uses.push(`${use.replaceAll(/\bit\b/g, wanted)};`);
    }
    this.#modules.push(made);
    return made;
  }

  #load(modules: readonly Module[]): void {
    const folder = modules[0]!.folder.slice('src/'.length);
    const names = modules.map(({ name }) => name);
    const listed = JSON.stringify(names);
    const flat = modules.filter(({ name }) => !name.includes('/'));
    /** A listing of a folder does not look into the folders below. */
    const overlook = (): void => {
      for (const one of modules) if (!flat.includes(one) && !this.#isImported(one.file)) this.#overlooked.add(one.file);
    };
    const ways: Array<() => string[]> = [
      () => modules.flatMap((one) => this.#import(one)),
      () => modules.flatMap(({ name }) => this.#take(`'./${folder}/${name}.js'`)),
      () => ['', `for (const name of ${listed}) {`, ...this.#take(`\`./${folder}/\${name}.js\``), '}'],
      () => ['', `for (const name of ${listed}) {`, ...this.#take(`'./${folder}/' + name + '.js'`), '}'],
      () => (overlook(), this.#listing(folder)),
      () => (overlook(), this.#lookAround(folder)),
      () => (overlook(), this.#hand(folder, flat)),
      () => modules.flatMap(({ name }) => this.#take(this.#joined(`'${folder}', '${name}.js'`))),
      () => ['', `for (const name of ${listed}) {`, ...this.#take(this.#joined(`'${folder}', name + '.js'`)), '}'],
      () => {
        const list = `${folder}Files`;
        const entries = names.map((name) => `  ${JSON.stringify(name)}: './${folder}/${name}.js',`);
        return [
          `const ${list} = {`,
          ...entries,
          '};',
          `for (const file of Object.values(${list})) {`,
          ...this.#take('file'),
          '}',
        ];
      },
      () =>
        modules.map(
          ({ name }) => `execFileSync(process.execPath, [join(here, '${folder}/${name}.js')], { stdio: 'inherit' });`,
        ),
      () =>
        modules.map(
          ({ name }) =>
            `execFileSync('node', ['src/${folder}/${name}.js'], { stdio: 'inherit', cwd: join(here, '..') });`,
        ),
      () => {
        for (const { file } of modules) if (!this.#isImported(file)) this.#idle.add(file);
        return [];
      },
    ];
    this.#main.push(...this.#one(ways)());
  }

  readonly #isImported = (file: string): boolean => this.#modules.some(({ imports }) => imports.has(file));

  /** An import that names what it wants. */
  #import(one: Module): string[] {
    this.#closed.add(one);
    const wanted = one.declarations.filter(({ exported }) => exported && this.#choose(2) === 1);
    const names = wanted.map(({ name }) => (name === 'run' ? `run as run${this.#names}` : name));
    this.#names++;
    this.#mainImports.set(one.file, names);
    return wanted.map(({ name, use }, at) => `${use.replaceAll(/\bit\b/g, names[at]!.split(' as ')[1] ?? name)};`);
  }

  /** Loads the module at a path that some expression gives, and does something with it. */
  #take(path: string): string[] {
    const load = this.format === 'module' ? `await import(${path})` : `require(${path})`;
    return this.#one([
      () => [`  ${load};`],
      () => [`  (${load}).run;`],
      () => [`  say(typeof (${load}).run);`],
      () => [`  for (const [key, value] of Object.entries(${load})) say(key + typeof value);`],
      () => ['  {', `    const { run } = ${load};`, '    say(typeof run);', '  }'],
    ])();
  }

  #joined(steps: string): string {
    const path = this.#one([`join(here, ${steps})`, `resolve(here, ${steps})`]);
    return this.format === 'module' ? `pathToFileURL(${path}).href` : path;
  }

  #listing(folder: string): string[] {
    const list = this.#one([
      `readdirSync(join(here, '${folder}'))`,
      ...(this.format === 'module' ? [`readdirSync(new URL('./${folder}/', import.meta.url))`] : []),
    ]);
    const path = this.#one([
      `\`./${folder}/\${file}\``,
      this.format === 'module' ? `pathToFileURL(join(here, '${folder}', file)).href` : `join(here, '${folder}', file)`,
    ]);
    return [`for (const file of ${list}.filter((one) => one.endsWith('.js')).sort()) {`, ...this.#take(path), '}'];
  }

  /** `readdir(__dirname)` in a file beside the modules, which finds each of them in some list. */
  #lookAround(folder: string): string[] {
    const file = `src/${folder}/all.js`;
    const own = this.format === 'module' ? ['here', 'import.meta.dirname'] : ['here', '__dirname'];
    this.#loaders.set(file, [
      `const names = readdirSync(${this.#one(own)}).filter((one) => one.endsWith('.js') && one !== 'all.js').sort();`,
      'const found = names.map((name) => ({ path: join(here, name) }));',
      'for (const one of found) {',
      ...this.#take(this.format === 'module' ? '`file://${one.path}`' : 'one.path'),
      '}',
    ]);
    this.#mainImports.set(file, []);
    return [];
  }

  /** Tells a function in another file about the folder, which loads all that is in there. */
  #hand(folder: string, flat: readonly Module[]): string[] {
    const place = this.#one([
      `join(here, '${folder}')`,
      `resolve(here, './${folder}')`,
      `\`\${here}/${folder}\``,
      `here + '/${folder}'`,
      ...(this.format === 'module' ? [`fileURLToPath(new URL('./${folder}', import.meta.url))`] : []),
    ]);
    const imported = flat.filter(({ file }) => this.#isImported(file)).length;
    const wait = this.format === 'module' ? 'await ' : '';
    this.#mainImports.set(LOAD_ALL, ['loadAll']);
    return this.#one([
      () => [`${wait}loadAll(${place});`],
      () => [`const ${folder} = ${place};`, `${wait}loadAll(${folder});`],
      // Where most of the folder is in use anyway, only a function that gets it can be the one that loads the rest.
      ...(flat.length > 2 * imported
        ? [
            () => [`${wait}loadAll({ folder: ${place} }.folder);`],
            () => [`for (const one of [${place}]) ${wait}loadAll(one);`],
            () => [`${wait}loadAll(resolve(here, '${folder}/*.js').slice(0, -5));`],
          ]
        : []),
    ])();
  }

  #loadAllText(): string {
    const isModule = this.format === 'module';
    return [
      isModule ? "import { readdirSync } from 'node:fs';" : "const { readdirSync } = require('node:fs');",
      ...(isModule ? ["import { pathToFileURL } from 'node:url';"] : []),
      `${isModule ? 'async ' : ''}function loadAll(folder) {`,
      "  for (const name of readdirSync(folder).filter((one) => one.endsWith('.js')).sort()) {",
      '    const path = `${folder}/${name}`;',
      `    const { run } = ${isModule ? 'await import(pathToFileURL(path).href)' : 'require(path)'};`,
      // A file that has nothing left may go too.
      '    if (run) console.log(name, typeof run);',
      '  }',
      '}',
      this.#exporting(['loadAll']),
    ].join('\n');
  }

  #exporting(names: readonly string[]): string {
    if (names.length === 0) return '';
    return this.format === 'module'
      ? `export { ${names.join(', ')} };\n`
      : `module.exports = { ${names.join(', ')} };\n`;
  }

  #importing(from: string, file: string, names: readonly string[]): string {
    const steps = from.split('/').length - 2;
    const path = `${steps === 0 ? './' : '../'.repeat(steps)}${file.slice('src/'.length)}`;
    if (this.format === 'module')
      return names.length > 0 ? `import { ${names.join(', ')} } from '${path}';` : `import '${path}';`;
    const taken = names.map((name) => name.replace(' as ', ': ')).join(', ');
    return names.length > 0 ? `const { ${taken} } = require('${path}');` : `require('${path}');`;
  }

  #moduleText({ file, declarations, greets, imports, uses }: Module): string {
    const isModule = this.format === 'module';
    const body = [
      ...declarations.map(({ text, exported }) => (exported && isModule ? `export ${text}` : text)),
      ...(greets === null ? [] : [greets.replace('$', `'hello from ${file}'`)]),
      ...uses.map((use) => use.replace(/^export_later\(\(\) => (.*)\);$/, '$1;')),
    ];
    const kit = KIT.names.filter((name) => new RegExp(`\\b${name}\\b`).test(body.join('\n')));
    return [
      ...(kit.length > 0 ? [this.#importing(file, 'src/kit.js', kit)] : []),
      ...[...imports].map(([other, names]) => this.#importing(file, other, names)),
      ...body,
      ...(isModule ? [] : [this.#exporting(declarations.filter(({ exported }) => exported).map(({ name }) => name))]),
      '',
    ].join('\n');
  }

  #loaderText(file: string, body: readonly string[], imports: ReadonlyMap<string, readonly string[]>): string {
    const helpers: Array<[string, readonly string[]]> = [
      ['node:child_process', ['execFileSync']],
      ['node:fs', ['readdirSync']],
      ['node:path', ['dirname', 'join', 'resolve']],
      ['node:url', ['fileURLToPath', 'pathToFileURL']],
    ];
    const isModule = this.format === 'module';
    const here = isModule ? 'const here = dirname(fileURLToPath(import.meta.url));' : 'const here = __dirname;';
    const lines = body.some((line) => /\bhere\b/.test(line)) ? [here, ...body] : body;
    const words = new Set(lines.join('\n').match(/\w+/g));
    const heads = helpers.flatMap(([from, all]) => {
      const names = all.filter((name) => words.has(name));
      if (names.length === 0) return [];
      return [
        isModule
          ? `import { ${names.join(', ')} } from '${from}';`
          : `const { ${names.join(', ')} } = require('${from}');`,
      ];
    });
    return [
      ...heads,
      ...(words.has('say') ? [this.#importing(file, 'src/kit.js', ['say'])] : []),
      ...[...imports].map(([other, names]) => this.#importing(file, other, names)),
      ...lines,
      '',
    ].join('\n');
  }
}
