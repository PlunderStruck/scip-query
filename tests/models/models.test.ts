import { readFileSync } from 'node:fs';
import { check, compile } from 'tla';
import { describe, expect, test } from 'vitest';

const model = readFileSync(new URL('./index-file.tla.ts', import.meta.url), 'utf8');

async function verdict(source: string): Promise<string> {
  const { status, violation } = await check(await compile({ source, fileName: 'index-file.tla.ts' }));
  return violation ? `${status}: ${violation.name}` : status;
}

describe.concurrent('replacing the index file while others read it', { timeout: 240_000 }, () => {
  test('shows every reader one published version and always ends', async () => {
    expect(await verdict(model)).toBe('success');
  });

  // Each of these takes out one thing the implementation does, to show that the model needs it.
  test.each([
    ['one updater at a time', "|| lockedBy !== 'nobody'", 'oneUpdater'],
    ['merging the log before the swap', "journal[named] = 'plain';", 'neverTorn'],
    ['shutting out readers during the swap', 'aloneOn = named;', 'neverTorn'],
    ['copying into a file that is being read', "if (isRead(named)) updater[self] = 'shared';\n  else", 'neverTorn'],
  ])('needs %s', async (_, step, broken) => {
    expect(model).toContain(step);
    expect(await verdict(model.replace(step, ''))).toBe(`invariant-violation: ${broken}`);
  });
});
