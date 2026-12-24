import { quoteShellArgument } from '../../domain/shell-arguments.js';
import { CODE_CLI_DEFAULTS } from '../query-invocation-policy.js';
import {
  codeBatch,
  type CodeBatchEntry,
  type CodeBatchResult,
  type CodeFileMemberMode,
  type CodeResult,
} from '../../queries/navigation/code.js';
import { resolveFile } from '../../queries/internal/file-resolution.js';
import { outline } from '../../queries/navigation/outline.js';
import { refs, type RefResult } from '../../queries/navigation/refs.js';
import { REPOSITORY_OBSERVATION_OPERATION } from '../command-operation.js';
import type { CommandDescriptor } from '../command-kit/command-descriptor-types.js';
import {
  doc,
  agentContract,
  option,
  parseNonNegativeInteger,
  parsePositiveInteger,
  withCompactJsonOptions,
  withJsonOption,
} from '../command-kit/command-spec-builders.js';
import {
  booleanOptionValue,
  dbCommand,
  definedNumberOption,
  numberOptionValue,
  printJsonEnvelope,
  stringArg,
  stringArrayArg,
  stringOptionValue,
} from '../command-kit/command-execution.js';
import { displayLine, displayPathRange, displayRange, render } from '../render.js';
import { renderSourceEvidence } from '../source-emission-session.js';
import {
  noMatchMessage,
  symbolResolutionBefore,
  symbolResolutionEmptyMessage,
  withSymbolResolutionJson,
} from './symbol-resolution.js';
import {
  codeBatchResultOnlyJson,
  codeResultOnlyJson,
  singleExactCodeResult,
} from '../../queries/navigation/code-result-json.js';

const handleOutline = dbCommand(({ db, args, opts }) => {
  const filePattern = stringArg(args, 0);
  const showSignatures = booleanOptionValue(opts, 'signatures');
  const roots = outline(db, filePattern);
  if (booleanOptionValue(opts, 'json')) {
    printJsonEnvelope('outline', args, opts, roots);
    return;
  }
  const file = resolveFile(db, filePattern);
  if (roots.length === 0) return render.empty(`${file} declares nothing the index knows of.`);
  console.log(file);

  function printTree(nodes: typeof roots, indent: number, owner: string): void {
    for (const { shortName, startLine, endLine, signature, children } of nodes) {
      const name = shortName.startsWith(`${owner}.`) ? shortName.slice(owner.length + 1) : shortName;
      const shown = showSignatures && signature ? `  - ${trimSignature(signature)}` : '';
      console.log(`${'  '.repeat(indent)}${displayRange(startLine, endLine)}  ${name}${shown}`);
      printTree(children, indent + 1, shortName);
    }
  }
  // The file itself is the first line already.
  for (const root of roots) {
    if (root.symbol.endsWith('/')) printTree(root.children, 0, '');
    else printTree([root], 0, '');
  }
});

function trimSignature(signature: string): string {
  const maxLength = 120;
  return signature.length > maxLength ? `${signature.slice(0, maxLength - 3)}...` : signature;
}

const handleRefs = dbCommand(({ db, args, opts }) => {
  const target = stringArg(args, 0);
  const all = refs(db, target);
  const rows = all.slice(0, numberOptionValue(opts, 'limit'));
  const omitted = all.length - rows.length;
  if (booleanOptionValue(opts, 'json')) {
    const counted = { totalKnown: true, returned: rows.length, total: all.length } as const;
    printJsonEnvelope('refs', args, opts, withSymbolResolutionJson(db, target, rows, 'references'), {
      coverage: omitted > 0 ? { ...counted, complete: false, omitted } : { ...counted, complete: true, omitted: 0 },
    });
    return;
  }
  if (rows.length === 0) return render.empty(symbolResolutionEmptyMessage(db, target, 'No references found.'));
  symbolResolutionBefore(db, target);
  render.groupedByFile(rows, referenceText);
  if (omitted > 0) console.log(`\n${omitted} more reference(s) not shown; run again without --limit to see them.`);
});

const handleCode = dbCommand(({ db, args, opts }) => {
  const selectors = stringArrayArg(args, 0);
  const context = definedNumberOption(opts, 'context', 0);
  const members = codeFileMemberMode(opts);
  const result = codeBatch(db, selectors, {
    context,
    members,
    localCalls: booleanOptionValue(opts, 'localCalls'),
    literals: booleanOptionValue(opts, 'bindings'),
  });
  const single = singleExactCodeResult(result);
  if (booleanOptionValue(opts, 'json')) {
    if (single) {
      const query = selectors[0]!;
      printJsonEnvelope('code', selectors, opts, withSymbolResolutionJson(db, query, single, 'code'), {
        resultOnly: codeResultOnlyJson(db, query, single),
      });
      return;
    }
    printJsonEnvelope('code', selectors, opts, result, {
      coverage: {
        complete: true,
        totalKnown: true,
        returned: result.entries.length,
        total: result.requested,
        omitted: 0,
      },
      resultOnly: codeBatchResultOnlyJson(result),
    });
    return;
  }
  const packet = single ? codeResultText(single, result.literalValues, true) : codeBatchText(result, true);
  if (single) {
    process.stdout.write(packet);
    return;
  }
  const onlyEntry = result.entries[0];
  if (result.requested === 1 && onlyEntry?.status === 'missing') {
    return render.empty(noMatchMessage(onlyEntry.selector, onlyEntry.suggestions));
  }
  process.stdout.write(packet);
});

function codeFileMemberMode(opts: Readonly<Record<string, unknown>>): CodeFileMemberMode {
  const value = stringOptionValue(opts, 'members') ?? CODE_CLI_DEFAULTS.members;
  if (value === 'exported' || value === 'all') return value;
  throw new RangeError(`--members must be "exported" or "all", got "${value}".`);
}

function codeBatchText(result: CodeBatchResult, sessionAware = false): string {
  const lines: string[] = [];
  appendCodeBatchSources(lines, result, sessionAware);
  appendCodeBatchSections(lines, result);
  appendLiteralValues(lines, result.literalValues);
  appendCodeFreshness(
    lines,
    result.entries.flatMap((entry) => entry.results),
  );
  return `${lines.join('\n')}\n`;
}

function appendCodeBatchSources(lines: string[], result: CodeBatchResult, sessionAware: boolean): void {
  const rendered = new Set<string>();
  for (const entry of result.entries) {
    for (const source of entry.results) {
      const key = `${source.relativePath}:${source.startLine}:${source.endLine}`;
      if (rendered.has(key)) {
        lines.push(
          '',
          `  ${entry.selector}: source already included at ${displayPathRange(source.relativePath, source.startLine, source.endLine)}.`,
        );
        continue;
      }
      rendered.add(key);
      if (result.requested > 1 || entry.status === 'ambiguous') lines.push('', `  selector ${entry.selector}`);
      appendCodeResult(lines, source, sessionAware);
    }
  }
}

function appendCodeBatchSections(lines: string[], result: CodeBatchResult): void {
  const fileSources = result.entries.filter((entry) => (entry.fileCoverage?.omittedDefinitions ?? 0) > 0);
  if (fileSources.length > 0) {
    lines.push('', 'Omitted file definitions');
    for (const entry of fileSources) appendCodeFileCoverage(lines, entry);
  }

  const rangeSources = result.entries.filter((entry) => (entry.rangeCoverage?.omittedDefinitions ?? 0) > 0);
  if (rangeSources.length > 0) {
    lines.push('', 'Omitted referenced definitions');
    for (const entry of rangeSources) appendCodeRangeCoverage(lines, entry);
  }

  const ambiguous = result.entries.filter((entry) => entry.status === 'ambiguous');
  if (ambiguous.length > 0) {
    lines.push('', 'Ambiguous selectors');
    for (const entry of ambiguous) appendCodeAmbiguity(lines, entry);
  }

  const missing = result.entries.filter((entry) => entry.status === 'missing');
  if (missing.length > 0) {
    lines.push('', 'Missing selectors');
    for (const entry of missing) {
      appendCodeMissingSelector(lines, entry);
    }
  }
}

function appendCodeMissingSelector(lines: string[], entry: CodeBatchEntry): void {
  const suggestions = entry.suggestions.length > 0 ? ` Suggestions: ${entry.suggestions.join(', ')}` : '';
  lines.push(
    `  ${entry.selector}: ${entry.reason === 'definition-source-unreadable' ? 'definition source unreadable.' : 'no definition matched.'}${suggestions}`,
  );
}

function appendCodeRangeCoverage(lines: string[], entry: CodeBatchEntry): void {
  const coverage = entry.rangeCoverage;
  if (!coverage) return;
  lines.push(
    `  ${entry.selector} — requested lines returned plus ${coverage.returnedBodies} same-file callable body(ies), covering ${coverage.returnedDefinitions}/${coverage.referencedDefinitions} statically attributed same-file definition(s).`,
    `    basis: ${coverage.basis}; dynamic calls and references outside the requested lines are not claimed`,
  );
  if (coverage.omittedLedger.length === 0) return;
  lines.push('    OMITTED REFERENCED DEFINITIONS');
  for (const definition of coverage.omittedLedger) {
    lines.push(
      `      ${displayPathRange(definition.relativePath, definition.startLine, definition.endLine)}  ${definition.shortName}`,
    );
  }
}

function codeResultText(
  result: CodeResult,
  literals: CodeBatchResult['literalValues'] = [],
  sessionAware = false,
): string {
  const lines: string[] = [];
  appendCodeResult(lines, result, sessionAware);
  appendLiteralValues(lines, literals);
  appendCodeFreshness(lines, [result]);
  return `${lines.join('\n')}\n`;
}

function appendCodeFreshness(lines: string[], results: readonly CodeResult[]): void {
  const observations = results.flatMap((result) => (result.freshness ? [result.freshness] : []));
  if (observations.length === 0) return;
  const semantic = {
    aligned: observations.filter((item) => item.semantic.state === 'aligned').length,
    stale: observations.filter((item) => item.semantic.state === 'stale').length,
    unavailable: observations.filter((item) => item.semantic.state === 'unavailable').length,
  };
  if (semantic.stale || semantic.unavailable)
    lines.push(`Index identity: ${semantic.stale} stale, ${semantic.unavailable} unavailable; source text is current.`);
}

function appendCodeResult(lines: string[], result: CodeResult, sessionAware: boolean): void {
  if (sessionAware) {
    lines.push(
      renderSourceEvidence({
        relativePath: result.relativePath,
        startLine: result.startLine,
        source: result.source,
        sessionPolicy: 'exact-unit',
        ownerSymbol: result.shortName,
        headerSuffix: `  ${result.shortName}  [${result.language ?? 'unknown'}]`,
        indent: '',
        sourceIndent: '  ',
        showFocusMarker: false,
        lineNumberWidth: 4,
        blankAfterHeader: true,
      }),
    );
    return;
  }
  lines.push(
    `${displayPathRange(result.relativePath, result.startLine, result.endLine)}  ${result.shortName}  [${result.language ?? 'unknown'}]`,
    '',
  );
  const sourceLines = result.source.split('\n');
  for (let index = 0; index < sourceLines.length; index++) {
    lines.push(`  ${String(displayLine(result.startLine + index)).padStart(4)}  ${sourceLines[index]}`);
  }
}

function appendCodeFileCoverage(lines: string[], entry: CodeBatchEntry): void {
  const coverage = entry.fileCoverage;
  if (!coverage) return;
  lines.push(
    `  ${entry.selector} — ${coverage.returnedBodies} source body(ies) cover ${coverage.returnedDefinitions}/${coverage.totalDefinitions} indexed definition(s); ${coverage.omittedDefinitions} omitted definition(s) disclosed below.`,
    `    basis: ${coverage.basis}; members=${coverage.members}`,
  );
  if (coverage.omittedLedger.length === 0) return;
  lines.push('    OMITTED FILE-LOCAL DEFINITIONS');
  for (const definition of coverage.omittedLedger) {
    const signature = definition.signature ? ` — ${trimSignature(definition.signature)}` : '';
    const nested = definition.nestedDefinitions > 0 ? ` (+${definition.nestedDefinitions} nested definition(s))` : '';
    lines.push(
      `      ${'  '.repeat(definition.depth)}${displayPathRange(definition.relativePath, definition.startLine, definition.endLine)}  ${definition.shortName}${signature}${nested}`,
    );
  }
  const omittedRoots = coverage.omittedLedger.filter((definition) => definition.depth === 0);
  for (let index = 0; index < omittedRoots.length; index += 24) {
    const group = omittedRoots.slice(index, index + 24);
    lines.push(
      `    Read omitted units together: scip-query code ${group
        .map((definition) =>
          quoteShellArgument(
            `${definition.relativePath}:${displayLine(definition.startLine)}-${displayLine(definition.endLine)}`,
          ),
        )
        .join(' ')}`,
    );
  }
}

function appendCodeAmbiguity(lines: string[], entry: CodeBatchEntry): void {
  lines.push(
    `  ${entry.selector} — ${entry.totalCandidates} candidate(s); ${entry.results.length > 0 ? 'all candidate bodies returned above' : 'no body selected'}.`,
  );
  for (const candidate of entry.candidates) {
    lines.push(
      `    ${displayPathRange(candidate.relativePath, candidate.startLine, candidate.endLine)}  ${candidate.shortName}`,
    );
  }
  if (entry.omittedCandidates > 0) lines.push(`    ... ${entry.omittedCandidates} additional candidate identity(ies).`);
  if (entry.candidates.length > 0) {
    lines.push(
      `    Read shown candidates together: scip-query code ${entry.candidates
        .map((candidate) =>
          quoteShellArgument(
            `${candidate.relativePath}:${displayLine(candidate.startLine)}-${displayLine(candidate.endLine)}`,
          ),
        )
        .join(' ')}`,
    );
  }
}

function appendLiteralValues(lines: string[], values: CodeBatchResult['literalValues']): void {
  if (values.length === 0) return;
  lines.push('', 'LITERAL VALUES');
  for (const { name, relativePath, startLine, endLine, source } of values)
    lines.push(`  inline  ${name} @ ${displayPathRange(relativePath, startLine, endLine)}`, `    ${source}`);
}

/**
 * These direct-navigation descriptors are command definitions whose
 * handlers depend only on their own query modules, allowing these common
 * invocations to load without initializing the complete command catalog.
 */
export const directNavigationQueryCommandDescriptors: CommandDescriptor[] = [
  {
    id: 'refs',
    command: 'refs <symbol>',
    description: 'Find all files referencing a symbol',
    options: withCompactJsonOptions([
      option('-n, --limit <n>', 'Maximum reference sites to return; default is every one', parsePositiveInteger),
    ]),
    agent: {
      operation: REPOSITORY_OBSERVATION_OPERATION,
      answers: ['Which files reference this symbol?', 'Is this symbol used anywhere, or only defined?'],
      returns: ['referencing file paths', 'reference line numbers grouped by file'],
      inputs: ['symbol'],
      coverage: 'complete',
    },
    renderShape: 'grouped-by-file',
    docs: doc('Navigation', ['scip-query refs login']),
    handler: handleRefs,
  },
  {
    id: 'outline',
    command: 'outline <file>',
    description: 'Tree view of symbols in a file, with line ranges',
    agent: {
      ...agentContract(
        'What symbols and nesting exist in this file?',
        'symbol names, nesting, and line ranges',
        ['file'],
        'complete',
        undefined,
        REPOSITORY_OBSERVATION_OPERATION,
      ),
    },
    options: withJsonOption([option('--signatures', 'Show trimmed symbol signatures')]),
    renderShape: 'custom',
    docs: doc('Navigation'),
    handler: handleOutline,
  },
  {
    id: 'code',
    command: 'code <selectors...>',
    description: 'Read exact definitions, line ranges, or file export surfaces',
    agent: {
      ...agentContract(
        'What exact source defines these symbols, ranges, or file surfaces?',
        'per-selector resolution, complete definition source, exact ranges, optional same-file call closure, file export surfaces, and omitted-local ledgers',
        [['symbol', 'file']],
        'complete',
        undefined,
        REPOSITORY_OBSERVATION_OPERATION,
      ),
      resultUnits: { kind: 'field', field: 'code' },
    },
    options: withJsonOption([
      option(
        '-C, --context <n>',
        'Extra lines of context above/below',
        parseNonNegativeInteger,
        CODE_CLI_DEFAULTS.context,
      ),
      option('--bindings', 'Also display referenced literal values outside the requested source'),
      option('--local-calls', 'Also read statically attributed same-file callees of a selected line range'),
      option(
        '--members <exported|all>',
        'For file selectors, return the exported surface or the complete file',
        undefined,
        CODE_CLI_DEFAULTS.members,
      ),
    ]),
    renderShape: 'custom',
    docs: doc('Navigation', ['scip-query code parseRequest handleRequest', 'scip-query code src/api.ts src/web.ts']),
    handler: handleCode,
  },
];

function referenceText(reference: RefResult): string {
  const use = reference.evidence === 'indexed-definition' ? 'definition' : (reference.use ?? 'reference');
  const place = reference.enclosing ? ` in ${reference.enclosing}` : '';
  return `  line ${displayLine(reference.line)}  ${use}${place}`;
}
