import { asks, GIVEN, PASSED, text, upper, type Form } from './requests.js';

/** Ways to send people to a path. */
export const LINKS: Readonly<Record<string, Form>> = {
  link: { code: ({ name, path }) => asks(name, `<Link href={${text(path)}}>Go</Link>`) },
  'link with a query': { code: ({ name, path }) => asks(name, `<Link href={\`${path}?tab=\${key}\`}>Go</Link>`) },
  'link in quotes': { takes: 'whole', code: ({ name, path }) => asks(name, `<Link to="${path}" />`) },
  'link with an object': {
    code: ({ name, path }) => asks(name, `<Link href={{ pathname: ${text(path)}, query: { id } }}>Go</Link>`),
  },
  'link under a condition': {
    code: ({ name, path }) => asks(name, `<Link href={id ? ${text(path)} : undefined}>Go</Link>`),
  },
  push: { code: ({ name, path }) => asks(name, `router.push(${text(path)})`) },
  'replace with an object': { code: ({ name, path }) => asks(name, `router.replace({ pathname: ${text(path)} })`) },
  navigate: { code: ({ name, path }) => asks(name, `navigate(${text(path)}, { replace: true })`) },
  redirect: { code: ({ name, path }) => asks(name, `redirect(${text(path)})`) },
  menu: {
    takes: 'whole',
    code: ({ name, path }) =>
      `const ${upper(name)} = [{ label: 'One', href: '${path}' }];\n${asks(name, `<ul>{${upper(name)}.map((one) => <li>{one.label}</li>)}</ul>`)}`,
  },
  'constant of another file': {
    takes: 'whole',
    shared: ({ name, path }) => `export const ${upper(name)} = { page: '${path}' } as const;\n`,
    code: ({ name }) => `import { ${upper(name)} } from './paths';\n${asks(name, `router.push(${upper(name)}.page)`)}`,
  },
  'helper of another file': {
    shared: ({ name, path }) => `export const pathOf${name} = ${GIVEN} => ${text(path)};\n`,
    code: ({ name }) =>
      `import { pathOf${name} } from './paths';\n${asks(name, `<Link href={pathOf${name}${PASSED}}>Go</Link>`)}`,
  },
};
