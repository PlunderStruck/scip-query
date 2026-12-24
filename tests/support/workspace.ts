import fc from 'fast-check';
import type { Files } from './project.js';

/** A package of the project itself, offered under a name but made from sources that lie somewhere else. */
interface Offer {
  manifest: Record<string, unknown>;
  /** Where the sources are, below the package. */
  sources: string;
  /** Paths others can import, after the package's name, and the source file behind each. */
  paths: Readonly<Record<string, string>>;
  tsconfig?: object;
}

const OFFERS: readonly Offer[] = [
  {
    manifest: { main: 'dist/index.js', types: 'dist/index.d.ts' },
    sources: 'src/',
    paths: { '': 'index', '/dist/sub': 'sub', '/dist/deep/index.js': 'deep/index' },
  },
  {
    manifest: {
      exports: {
        '.': { types: './dist/index.d.ts', import: './dist/index.mjs', require: './dist/index.cjs' },
        './sub': { types: './dist/sub.d.ts', default: './dist/sub.js' },
        './deep': './dist/deep/index.js',
        './all/*': './dist/*.js',
      },
    },
    sources: 'src/',
    paths: { '': 'index', '/sub': 'sub', '/deep': 'deep/index', '/all/sub': 'sub', '/all/deep/index': 'deep/index' },
  },
  // A bundler puts everything into one file under a name of its own.
  { manifest: { main: './dist/kit.cjs.js', module: './dist/kit.esm.js' }, sources: 'src/', paths: { '': 'index' } },
  {
    manifest: { exports: { '.': './dist/esm/index.js', './sub': './dist/esm/sub.js' } },
    sources: 'src/',
    paths: { '': 'index', '/sub': 'sub' },
  },
  {
    manifest: { main: 'build/index.js', exports: { '.': './build/index.js', './*': './build/*.js' } },
    sources: 'code/',
    paths: { '': 'index', '/sub': 'sub', '/deep/index': 'deep/index' },
    tsconfig: { compilerOptions: { outDir: 'build', rootDir: 'code' } },
  },
  { manifest: { main: 'lib/index.js' }, sources: '', paths: { '': 'index', '/sub': 'sub', '/lib/sub.js': 'sub' } },
  { manifest: { types: './src/index.ts' }, sources: 'src/', paths: { '': 'index', '/src/sub': 'sub' } },
];

const SOURCES = ['index', 'sub', 'deep/index'];

export interface Workspace {
  files: Files;
  links: Readonly<Record<string, string>>;
  /** The file of the application that uses packages, and what it uses, by the file each comes from. */
  user: string;
  used: Readonly<Record<string, string>>;
}

export const workspaces: fc.Arbitrary<Workspace> = fc
  .record({
    packages: fc.array(
      fc.record({
        offer: fc.constantFrom(...OFFERS),
        scoped: fc.boolean(),
        ending: fc.constantFrom('.ts', '.tsx', '.js'),
        installed: fc.boolean(),
        /** Someone has built it. Git ignores the result. */
        built: fc.boolean(),
      }),
      { minLength: 1, maxLength: 4 },
    ),
    user: fc.constantFrom('packages/app/src/main.ts', 'src/main.ts', 'main.ts'),
  })
  .map(({ packages, user }) => {
    const files: Record<string, string> = {
      'package.json': '{ "name": "everything", "private": true, "workspaces": ["packages/*"] }',
      '.gitignore': 'dist\nbuild\nlib\nnode_modules\n',
      'packages/app/package.json': '{ "name": "app" }',
    };
    const links: Record<string, string> = {};
    const used: Record<string, string> = {};
    const lines: string[] = [];
    packages.forEach(({ offer, scoped, ending, installed, built }, at) => {
      const name = scoped ? `@parts/kit${at}` : `kit${at}`;
      const home = `packages/folder${at}`;
      files[`${home}/package.json`] = JSON.stringify({ name, version: '0.0.0', ...offer.manifest });
      if (offer.tsconfig) files[`${home}/tsconfig.json`] = JSON.stringify(offer.tsconfig);
      const given = (source: string): string => `from${at}_${source.replace('/', '_')}`;
      for (const source of SOURCES) {
        files[`${home}/${offer.sources}${source}${ending}`] = `export const ${given(source)} = () => 1;\n`;
        if (built)
          for (const output of ['dist/', 'dist/esm/', 'build/', 'lib/'])
            files[`${home}/${output}${source}.d.ts`] = `export declare const ${given(source)}: () => number;\n`;
      }
      if (installed) links[`node_modules/${name}`] = home;
      Object.entries(offer.paths).forEach(([path, source], nth) => {
        lines.push(`import * as kit${at}_${nth} from '${name}${path}';`, `kit${at}_${nth}.${given(source)}();`);
        used[`${home}/${offer.sources}${source}${ending}`] = given(source);
      });
    });
    files[user] = `${lines.join('\n')}\n`;
    return { files, links, user, used };
  });
