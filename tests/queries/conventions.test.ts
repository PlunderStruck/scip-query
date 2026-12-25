import fc from 'fast-check';
import { expect, test } from 'vitest';
import { dead } from '../../src/queries/cleanup/dead.js';
import { type Files, withProject } from '../support/project.js';

/** A way to have files loaded without an import. */
interface Convention {
  /** Packages that a package.json asks for. */
  needs?: readonly string[];
  /** More of what is in that package.json. */
  offers?: Readonly<Record<string, unknown>>;
  /** Code that is loaded, and files that say so. */
  loaded: Files;
  /** Code that looks alike and is not. */
  idle: Files;
}

const PAGE = 'export default function Page() {\n  return null;\n}\n';
const PLAIN = 'export const value = 1;\n';
const STEP = 'export const up = () => 1;\nexport const down = () => 2;\n';

const CONVENTIONS: Readonly<Record<string, Convention>> = {
  next: {
    needs: ['next'],
    loaded: {
      'app/page.tsx': PAGE,
      'src/app/blog/[slug]/route.ts': PLAIN,
      'pages/about.tsx': PAGE,
      'middleware.ts': PLAIN,
    },
    idle: { 'app/helper.tsx': PAGE, 'src/app/blog/old.ts': PLAIN },
  },
  'next without a package.json of its own': {
    loaded: { 'site/next.config.js': 'export default {};\n', 'site/app/layout.tsx': PAGE },
    idle: { 'site/app/helper.tsx': PAGE, 'other/app/layout.tsx': PAGE },
  },
  docusaurus: {
    needs: ['@docusaurus/core'],
    loaded: { 'src/pages/index.tsx': PAGE, 'src/theme/Root.tsx': PAGE },
    idle: { 'src/components/Old.tsx': PAGE },
  },
  strapi: {
    needs: ['@strapi/strapi'],
    loaded: { 'config/server.ts': PLAIN, 'src/api/post/routes/post.ts': PLAIN, 'src/index.ts': PLAIN },
    idle: { 'src/unused.ts': PLAIN },
  },
  gatsby: {
    needs: ['gatsby'],
    loaded: { 'src/html.tsx': PAGE, 'src/templates/post.tsx': PAGE, 'gatsby-node.ts': PLAIN },
    idle: { 'src/components/Old.tsx': PAGE },
  },
  'queries that code is made from': {
    needs: ['@graphql-codegen/cli'],
    loaded: {
      'codegen.yml': 'schema: schema.graphql\ndocuments:\n  - src/**/*.{ts,tsx}\n  - extra/*.ts\n',
      'src/post/query.tsx': 'export const query = gql`{ post }`;\ndeclare const gql: (text: unknown) => string;\n',
      'extra/query.ts': 'export const other = graphql(`{ user }`);\ndeclare const graphql: (text: string) => string;\n',
    },
    idle: { 'src/post/plain.ts': PLAIN, 'more/query.ts': 'export const third = "gql";\n' },
  },
  'a schema that a setting names': {
    needs: ['drizzle-orm'],
    loaded: {
      'drizzle.config.ts': "export default { schema: './src/schema/{users,posts}.ts' };\n",
      'src/schema/users.ts': PLAIN,
      'src/schema/posts.ts': PLAIN,
    },
    idle: { 'src/schema/old.ts': PLAIN },
  },
  'numbered steps': {
    loaded: {
      'db/migrations/0001_init.ts': STEP,
      'db/migrations/20260114-add-index.ts': STEP,
      'db/seeds/01-users.ts': PLAIN,
      'prisma/migrations/1.4/0012_users/up.ts': STEP,
    },
    idle: { 'db/migration-helpers.ts': PLAIN, 'db/0001_notes.ts': PLAIN },
  },
  'what a function of a tool defines': {
    loaded: { 'src/mail.ts': 'const defineJob = (job: object) => job;\nexport default defineJob({ name: "mail" });\n' },
    idle: {
      'src/view.ts':
        'const defineComponent = (view: object) => view;\nexport default defineComponent({ name: "view" });\n',
    },
  },
  'folders of tools': {
    loaded: { '.release/publish.ts': PLAIN, '.storybook/theme.ts': PLAIN },
    idle: { '.archive/publish.ts': PLAIN, '.old/theme.ts': PLAIN },
  },
  'settings of tools': {
    loaded: {
      'vite.config.ts': PLAIN,
      'webpack.prod.js': PLAIN,
      'knexfile.ts': PLAIN,
      'plopfile.js': PLAIN,
      'codegen.ts': PLAIN,
    },
    idle: { 'webpack-helpers.ts': PLAIN, 'src/plop.ts': PLAIN },
  },
  'types of a file beside it': {
    loaded: {
      'src/cli.ts': "import { start } from './old.js';\nstart();\n",
      'src/old.js': 'export const start = () => 1;\nexport const stop = () => 2;\n',
      'src/old.d.ts': 'export declare const start: () => number;\nexport declare const stop: () => number;\n',
    },
    idle: { 'src/older.js': 'export const start = () => 1;\n' },
  },
  'a build in several folders': {
    offers: { main: 'build/cjs/index.js', module: './build/esm/index.js' },
    loaded: { 'lib/index.ts': PLAIN },
    idle: { 'lib/other.ts': PLAIN },
  },
  'a program without an ending': {
    loaded: { 'bin/deploy': "#!/usr/bin/env node\nrequire('../tools/deploy.js');\n", 'tools/deploy.ts': PLAIN },
    idle: { 'tools/other.ts': PLAIN },
  },
  'a name in a list beside it': {
    loaded: { 'views/list.json': '{ "views": ["big-table.tsx"] }\n', 'views/big-table.tsx': PAGE },
    idle: { 'views/small-table.tsx': PAGE, 'other/big-table.tsx': PAGE },
  },
  'a folder in a list': {
    loaded: {
      'workers.json': '{ "folder": "src/workers" }\n',
      'src/workers/mail.ts': PLAIN,
      'src/workers/sync.ts': PLAIN,
    },
    idle: { 'src/other/mail.ts': PLAIN },
  },
  'a folder that a function gets': {
    loaded: {
      'src/main.ts':
        "import { join } from 'node:path';\nimport { loadAll } from 'some-loader';\nloadAll(join(import.meta.dirname, 'parts'));\n",
      'src/parts/mail.ts': PLAIN,
      'src/parts/sync.ts': PLAIN,
    },
    idle: { 'src/other/mail.ts': PLAIN },
  },
  'a kind of file that a function gets': {
    loaded: {
      'src/main.ts': "import { loadAll } from 'some-loader';\nloadAll({ entities: ['src/**/*.entity.ts'] });\n",
      'src/users/user.entity.ts': PLAIN,
      'src/posts/deep/post.entity.ts': PLAIN,
    },
    idle: { 'src/users/user.helper.ts': PLAIN },
  },
  'functions at the edge': {
    loaded: { 'supabase/functions/hello/index.ts': PLAIN },
    idle: { 'supabase/functions/hello/old.ts': PLAIN },
  },
};
const CODE = /\.[jt]sx?$/;

const under = (folder: string, files: Files): Files =>
  Object.fromEntries(Object.entries(files).map(([path, text]) => [folder + path, text]));

test('dead leaves what a convention loads, and lists the files beside it that none does', async () => {
  const some = fc.uniqueArray(fc.constantFrom(...Object.keys(CONVENTIONS)), { minLength: 1, maxLength: 6 });
  await fc.assert(
    fc.asyncProperty(some, fc.constantFrom('packages/', 'apps/web-'), async (names, start) => {
      const parts = names.map((name, at) => ({
        ...CONVENTIONS[name]!,
        folder: names.length === 1 ? '' : `${start}${at}/`,
      }));
      const files = Object.assign(
        {},
        ...parts.map(({ folder, needs = [], offers = {}, loaded, idle }) =>
          under(folder, {
            'package.json': JSON.stringify({
              name: `example-${folder}`,
              private: true,
              type: 'module',
              dependencies: Object.fromEntries(needs.map((name) => [name, '1.0.0'])),
              ...offers,
            }),
            ...loaded,
            ...idle,
          }),
        ),
      ) as Files;
      await withProject(files, (db) => {
        const listed = dead(db).files.map(({ file }) => file);
        const idle = parts.flatMap((one) => Object.keys(under(one.folder, one.idle))).filter((file) => CODE.test(file));
        expect(listed.sort()).toEqual(idle.sort());
      });
    }),
  );
});
