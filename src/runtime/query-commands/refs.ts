import {
  componentRefs,
  possibleRefs,
  refs,
  relatedMembers,
  unnamedRefs,
  type RefResult,
  type RelatedMember,
} from '../../queries/navigation/refs.js';
import type { ScipDatabase } from '../../storage/db.js';
import { propertyFilledBy } from '../../symbols/place-lookup.js';
import { resolveSymbol } from '../../symbols/symbol-lookup.js';
import { lookupName, nameInFile } from '../../symbols/symbol-parser.js';
import { option } from '../command-kit/command-spec-builders.js';
import { queryCommand, rowLimit, stringArg } from '../command-kit/command-execution.js';
import { linesFromOne } from '../command-kit/json-output.js';
import { displayLine, displayPathRange, sections } from '../command-kit/render.js';
import { ALSO, possibleRows, relatedRows } from './related-uses.js';
import { usesRows, WITH_CODE } from './use-rows.js';
import { failIfUnknown, nothingAbout, symbolNotice, withSymbolResolutionJson } from './symbol-resolution.js';

interface References {
  all: RefResult[];
  /** Lines that get it with all of its file. */
  unnamed: RefResult[];
  /** Lines of components, which the index does not have. */
  components: RefResult[];
  possible: ReturnType<typeof possibleRefs>;
  related: RelatedMember[];
}

/** What `lazy(() => import('./page'))` does. */
const TAKES_ALL = ['takes its file without naming it', 'take its file without naming it'] as const;

/** Found by what a component imports, because the index has nothing of it. */
const IN_COMPONENTS = ['uses it, by the text of a component', 'use it, by the text of components'] as const;

/** Uses printed before `--full`. */
const USES = 200;

export const refsCommandDescriptor = queryCommand<References>(
  {
    id: 'refs',
    command: 'refs <symbol>',
    group: 'Find your way',
    description: `Every line that uses a symbol, with its code when there are at most ${WITH_CODE}`,
    options: [option('--full', `Print every line, not the first ${USES}`)],
    examples: ['scip-query refs parseConfig', 'scip-query refs src/config.ts:42', 'scip-query refs react/useEffect'],
  },
  {
    query: ({ db, args }) => {
      const asked = symbolAsked(db, args);
      return {
        all: refs(db, asked),
        unnamed: unnamedRefs(db, asked),
        components: componentRefs(db, asked),
        possible: possibleRefs(db, asked),
        related: relatedMembers(db, asked),
      };
    },
    toJson: ({ all, unnamed, components, possible, related }, { db, args }) => ({
      ...withSymbolResolutionJson(db, symbolAsked(db, args), all, 'references'),
      unnamed: linesFromOne(unnamed),
      components: linesFromOne(components),
      possible: linesFromOne(possible),
      related: linesFromOne(related),
    }),
    text: ({ all, unnamed, components, possible, related }, { db, args, opts }) => {
      const asked = symbolAsked(db, args);
      if (all.length + unnamed.length + components.length + possible.length + related.length === 0)
        return [nothingAbout(db, asked, 'No references found.')];
      const limit = rowLimit(opts, USES);
      const { match } = resolveSymbol(db, asked);
      const uses = all.filter(isUse);
      const name = match ? calledAs(match.symbol) : asked.slice(asked.lastIndexOf('/') + 1);
      const inOthers = related.reduce((sum, member) => sum + member.uses, 0);
      const shown = uses.length + inOthers <= WITH_CODE ? related.filter((member) => member.uses > 0) : [];
      return sections(
        [
          ...symbolNotice(db, asked),
          ...(asked === stringArg(args, 0) ? [] : [`${stringArg(args, 0)} is run by who calls this:`]),
          ...(match
            ? [`${nameInFile(match.symbol)}  ${displayPathRange(match.relativePath, match.startLine, match.endLine)}`]
            : []),
          ...(uses.length === 0 && unnamed.length + components.length > 0 ? [] : usesRows(uses, name, limit)),
        ],
        unnamed.length > 0 ? usesRows(unnamed, name, limit, TAKES_ALL) : [],
        components.length > 0 ? usesRows(components, name, limit, IN_COMPONENTS) : [],
        ...shown.map(({ symbol, shortName, place, file, line }) => [
          `${ALSO[place]} ${shortName}  ${file}:${displayLine(line)}`,
          ...usesRows(refs(db, symbol!).filter(isUse), name, limit),
        ]),
        relatedRows(
          related.filter((member) => !shown.includes(member)),
          limit === Infinity,
        ),
        possibleRows(possible, limit === Infinity),
      );
    },
    after: ({ all }, { db, args }) => {
      if (all.length === 0) failIfUnknown(db, symbolAsked(db, args));
    },
  },
);

/** Code without a name of its own is used through the property that it fills. */
function symbolAsked(db: ScipDatabase, args: Parameters<typeof stringArg>[0]): string {
  const asked = stringArg(args, 0);
  return propertyFilledBy(db, asked)?.symbol ?? asked;
}

const isUse = ({ evidence }: RefResult): boolean => evidence !== 'indexed-definition';

/** What code that uses a symbol calls it. */
const calledAs = (symbol: string): string =>
  /([\w$]+)\.<constructor>/.exec(nameInFile(symbol))?.[1] ?? lookupName(symbol) ?? '';
