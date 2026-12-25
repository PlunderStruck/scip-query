import type { Files } from './project.js';
import {
  declared,
  eachRoute,
  file,
  folders,
  grouped,
  inApp,
  merged,
  writtenPath,
  type Route,
  type Server,
} from './servers.js';

/** A component that calls the function of a route. */
const component = ({ answers }: Route, name: string): string =>
  answers
    .map(({ work }) => `function ${work}() {}\nexport default function ${name}() {\n  return <p>{${work}()}</p>;\n}\n`)
    .join('');

/** Components with names of their own, and what stands in the table of the routes for each. */
function routed(
  routes: readonly Route[],
  line: (path: string, name: string, route: Route) => string,
): { components: string; lines: string } {
  const named = routes.map((route) => ({ route, name: `Page${route.answers[0]!.work}` }));
  return {
    components: named.map(({ route, name }) => component(route, name).replace('export default ', '')).join(''),
    lines: named.map(({ route, name }) => line(writtenPath(route.parts, 0), name, route)).join(''),
  };
}

const ELEMENTS = (routes: readonly Route[]): Files => {
  const { components, lines } = routed(routes, (path, name, { style }) => {
    const shown = style % 2 ? `element={<${name} />}` : `component={${name}}`;
    return `      <Route path="${path}" ${shown} />\n`;
  });
  const app = `export function App() {\n  return (\n    <Routes>\n${lines}    </Routes>\n  );\n}\n`;
  return file('src/routes.tsx', `import { Route, Routes } from 'react-router';\n${components}${app}`);
};

const TABLE = (routes: readonly Route[]): Files => {
  const { components, lines } = routed(routes, (path, name, { style, parts }) => {
    const shows = style % 2 ? `element: <${name} />` : `component: ${name}`;
    if (parts.length === 1 || style % 3) return `  { path: '${path}', ${shows} },\n`;
    const [first, ...others] = path.slice(1).split('/');
    const inner = `{ path: '${others.join('/')}', ${shows} }`;
    const layout = style % 2 ? ' component: Layout,' : '';
    return `  { path: '/${first}',${layout} children: [${inner}] },\n`;
  });
  const imports = "import { createRouter } from 'router';\nimport { Layout } from 'layout';\n";
  return file('src/routes.tsx', `${imports}${components}export const router = createRouter([\n${lines}]);\n`);
};

const all: Readonly<Record<string, Server>> = {
  'pages of next app': {
    packages: ['next'],
    takesRest: true,
    files: (routes) =>
      merged(routes.map((route) => file(`${inApp(routes)}/${grouped(route)}/page.tsx`, component(route, 'Page')))),
  },
  'pages of next': {
    packages: ['next'],
    takesRest: true,
    files: eachRoute((route) => file(`src/pages/${folders(route)}.tsx`, component(route, 'Page'))),
  },
  'screens of expo': {
    packages: ['expo-router'],
    files: (routes) => ({
      ...merged(routes.map((route) => file(`${inApp(routes)}/${grouped(route)}.tsx`, component(route, 'Screen')))),
      [`${inApp(routes)}/_layout.tsx`]: 'export default function Layout() {\n  return <div />;\n}\n',
    }),
  },
  'pages of svelte': {
    packages: ['@sveltejs/kit'],
    files: eachRoute((route) =>
      file(
        `src/routes/${grouped(route)}/+page.server.ts`,
        `${declared(route)}export const load = async () => ${route.answers[0]!.work}();\n`,
      ),
    ),
  },
  'pages of react router': {
    packages: ['@react-router/dev'],
    files: eachRoute((route) => {
      const path = route.parts.map(({ kind, word }) => (kind === 'open' ? `$${word}` : word)).join('.');
      return file(`app/routes/${route.style % 2 ? `_shop.${path}` : path}.tsx`, component(route, 'Page'));
    }),
  },
  'elements of a router': { packages: ['react-router'], isWritten: true, files: ELEMENTS },
  'table of a router': { packages: ['vue-router'], isWritten: true, files: TABLE },
};

/** What shows something under a path to people, who come by a link. */
export const PAGES: Readonly<Record<string, Server>> = Object.fromEntries(
  Object.entries(all).map(([name, server]) => [name, { ...server, isPage: true }]),
);
