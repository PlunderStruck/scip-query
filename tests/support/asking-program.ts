import fc from 'fast-check';
import type { Files } from './project.js';
import { canTake, client, IDLE, type Asking, type Form } from './requests.js';
import { manifest, pathTo, routesOf, running, type Route, type Server } from './servers.js';

/** Code that asks for something by a text, and the functions that run because of it. */
export interface AskingProgram {
  files: Files;
  links: { name: string; runs: string[] }[];
  works: string[];
}

/** More answers than this to one path say nothing. */
const MOST = 5;

/** What a reader would say that runs for something that asks. */
function runsFor(server: Server, routes: readonly Route[], form: Form, { path, method: own }: Asking): string[] {
  const { method = own } = form;
  const known = method === 'any' ? undefined : method;
  const some = running(server, routes, path, known);
  // Code that says no method where only a `POST` is answered most likely has not said all.
  const all = some.length === 0 && known === 'get' && !server.isWritten ? running(server, routes, path) : some;
  return server.isWritten && all.length > MOST ? [] : all;
}

/** A program of one of some frameworks, with code that asks for its routes in one of some forms, or has their paths for nothing. */
export const askingPrograms = (
  servers: Readonly<Record<string, Server>>,
  forms: Readonly<Record<string, Form>>,
): fc.Arbitrary<AskingProgram> =>
  fc
    .constantFrom(...Object.values(servers))
    .chain((server) =>
      fc.record({
        server: fc.constant(server),
        routes: routesOf(server),
        asking: fc.array(
          fc.record({
            route: fc.nat(99),
            form: fc.constantFrom(...Object.values(forms)),
            isPutIn: fc.boolean(),
            answer: fc.nat(9),
            more: fc.nat(5),
          }),
          { minLength: 1, maxLength: 8 },
        ),
        idle: fc.array(
          fc.record({ route: fc.nat(99), form: fc.constantFrom(...Object.keys(IDLE)), isPutIn: fc.boolean() }),
          { maxLength: 3 },
        ),
      }),
    )
    .map(({ server, routes, asking, idle }) => {
      const pathOf = (route: number, isPutIn: boolean, more = 0): string =>
        pathTo(routes[route % routes.length]!, ({ word }) => (isPutIn ? `\${${word}}` : '7'), more);
      const wanted = asking.flatMap(({ route, form, isPutIn, answer, more }, at) => {
        const { answers } = routes[route % routes.length]!;
        const path = pathOf(route, isPutIn, more);
        const one: Asking = { name: `ask${at}x`, path, method: answers[answer % answers.length]!.method };
        return canTake(form, path) ? [{ form, asking: one, runs: runsFor(server, routes, form, one) }] : [];
      });
      const silent = idle.map(({ route, form, isPutIn }, at) => ({
        form,
        name: `idle${at}x`,
        path: pathOf(route, isPutIn),
      }));
      return {
        files: { 'package.json': manifest(server), ...server.files(routes), ...client(wanted, silent) },
        links: [
          ...wanted.map(({ asking: { name }, runs }) => ({ name, runs })),
          ...silent.map(({ name }) => ({ name, runs: [] })),
        ],
        works: routes.flatMap(({ answers }) => answers.map(({ work }) => work)),
      };
    });
