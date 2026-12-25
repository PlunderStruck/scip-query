import fc from 'fast-check';
import { expect, test } from 'vitest';
import { askedPath } from '../../src/symbols/asked-path.js';
import { fits, partsOfPath } from '../../src/symbols/route-path.js';
import { askingPrograms, type AskingProgram } from '../support/asking-program.js';
import { expectLeads } from '../support/both-ways.js';
import { LINKS } from '../support/links.js';
import { messagePrograms } from '../support/messages.js';
import { PAGES } from '../support/pages.js';
import { withProject } from '../support/project.js';
import { FORMS } from '../support/requests.js';
import { RUNS } from '../support/runs.js';
import { SERVERS } from '../support/servers.js';

const checkBothWays = (programs: fc.Arbitrary<AskingProgram>): Promise<void> =>
  fc.assert(
    fc.asyncProperty(programs, ({ files, links, works }) => withProject(files, (db) => expectLeads(db, links, works))),
    { numRuns: RUNS },
  );

test('trace leads from code that asks for a path to what answers it, and back, however the path is written', () =>
  checkBothWays(askingPrograms(SERVERS, FORMS)));

test('trace leads from a link to the page that it opens, and back', () => checkBothWays(askingPrograms(PAGES, LINKS)));

test('trace leads from what sends an event or starts a job to what waits for it by that name, and back', () =>
  checkBothWays(messagePrograms));

test('no text takes long to look at, however much it is made to', async () => {
  const pieces = fc.array(
    fc.constantFrom('/', '{', '}', '${', '[', ']', '(', ')', '.', ':', '-', '*', 'a', 'a1', '?'),
    {
      minLength: 1,
      maxLength: 6,
    },
  );
  await fc.assert(
    fc.asyncProperty(pieces, pieces, fc.constantFrom('fetch', 'href', 'url:', ''), async (repeated, end, name) => {
      const key = `${repeated.join('').repeat(120)}`.slice(0, 118) + end.join('').slice(0, 2);
      const at = { documentId: 1, file: 'a.ts', startLine: 0, startChar: 0, endLine: 0, endChar: 1 };
      const started = performance.now();
      for (const path of askedPath({ name, key, hands: 0, isByName: false, ...at })?.paths ?? [])
        for (const part of partsOfPath(path)) fits(part, partsOfPath(key)[0] ?? '');
      expect(performance.now() - started).toBeLessThan(100);
    }),
    { numRuns: RUNS * 20 },
  );
});
