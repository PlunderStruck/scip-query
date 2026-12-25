import fc from 'fast-check';
import type { Files } from './project.js';
import { typedPrograms } from './typed-program.js';

/** Characters of one to four bytes, which count one or two in a column. */
const NOTES = ['a', 'é', '日本', '😀', 'e\u0301', '\u{10ffff}', '\ufeff'];

/** Typed programs as a bundler leaves them, on a few long lines, with letters of all kinds between the names. */
export const crowdedPrograms: fc.Arbitrary<{ files: Files }> = fc
  .record({
    program: typedPrograms,
    notes: fc.array(fc.constantFrom(...NOTES), { minLength: 1, maxLength: 9 }),
    /** How many lines become one. */
    lines: fc.integer({ min: 2, max: 400 }),
  })
  .map(({ program, notes, lines }) => ({
    files: Object.fromEntries(
      Object.entries(program.files).map(([path, text]) => {
        let at = 0;
        const joined = text
          .replaceAll(/\/\*\*.*?\*\//g, '')
          .replaceAll(/\n\s*/g, () => (++at % lines === 0 ? '\n' : ` /*${notes[at % notes.length]}*/ `));
        return [path, joined];
      }),
    ),
  }));
