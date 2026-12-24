import { writeFileSync } from 'node:fs';
import { format } from 'prettier';
import { renderCommandReferenceMarkdown } from '../src/runtime/command-kit/command-docs.js';
import { commandDescriptors } from '../src/runtime/commands/command-descriptors.js';

/** Writes `docs/COMMAND_REFERENCE.md`. `tests/docs/documentation.test.ts` fails when it is out of date. */
writeFileSync(
  new URL('../docs/COMMAND_REFERENCE.md', import.meta.url),
  await format(renderCommandReferenceMarkdown(commandDescriptors), { parser: 'markdown' }),
);
