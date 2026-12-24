import { expect, test } from 'vitest';
import { refs } from '../../src/queries/navigation/refs.js';
import { checkPrograms } from '../support/check-programs.js';

test('refs lists the line of every use', async () => {
  await checkPrograms(({ db, units, calls }) => {
    for (const unit of units) {
      const lines = calls.filter(({ to }) => to === unit).map(({ file, line }) => `${file}:${line}`);
      const used = refs(db, unit.selector).filter(({ use }) => use === 'call');
      expect(used.map(({ relativePath, line }) => `${relativePath}:${line}`).sort()).toEqual(
        [...new Set(lines)].sort(),
      );
    }
  });
});
