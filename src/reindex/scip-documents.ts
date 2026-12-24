import { fromBinary } from '@bufbuild/protobuf';
import { type Document, DocumentSchema, MetadataSchema, PositionEncoding, SymbolRole } from '@c4312/scip';
import { normalizeSafeProjectRelativePath } from '../domain/path-normalization.js';
import type { UseForm } from '../storage/occurrence-blobs.js';
import { readFileWithinLimit, SCIP_ARTIFACT_MAX_BYTES } from '../platform/bounded-file.js';
import { declarationExtent } from './declaration-extent.js';
import { documentRows, type IndexedOccurrence, inSourceOrder, type SourceRange } from './document-layout.js';
import type { DeclaredSymbol, DocumentRows } from './document-rows.js';
import { useForms } from './name-forms.js';
import { pythonImports } from './python-imports.js';
import { eachWireField } from './scip-wire.js';

const METADATA_FIELD = 1;
const DOCUMENTS_FIELD = 2;

/** The project's own files, as another indexer's documents need them. */
interface ProjectSources {
  has(path: string): boolean;
  read(path: string): string;
}

/**
 * The documents of an index another indexer wrote, without those of files the
 * project does not own. Decoded one at a time, since whole files can hold
 * gigabytes of objects.
 */
export function* scipDocuments(
  file: string,
  fallbackLanguage: string,
  sources: ProjectSources,
): Generator<DocumentRows> {
  const buffer = readFileWithinLimit(file, { inputKind: 'SCIP index', maxBytes: SCIP_ARTIFACT_MAX_BYTES });
  let producer = '';
  for (const { fieldNumber, valueStart, valueEnd } of eachWireField(buffer)) {
    const message = buffer.subarray(valueStart, valueEnd);
    if (fieldNumber === METADATA_FIELD) {
      const { toolInfo } = fromBinary(MetadataSchema, message);
      producer = `${toolInfo?.name ?? ''} ${toolInfo?.version ?? ''}`;
    } else if (fieldNumber === DOCUMENTS_FIELD) {
      const document = fromBinary(DocumentSchema, message);
      const path = normalizeSafeProjectRelativePath(document.relativePath);
      if (!sources.has(path)) continue;
      const lines = sources.read(path).split(/\r?\n/);
      const occurrences = occurrencesOf(document, producer, useForms(path, lines), lines);
      const isPython = /\.pyi?$/.test(path);
      yield documentRows({
        path,
        language: document.language || fallbackLanguage,
        own:
          (isPython && occurrences.find(({ symbol, defines }) => defines && PYTHON_MODULE.test(symbol))?.symbol) ||
          null,
        occurrences,
        declared: declaredBy(document),
        imports: isPython ? pythonImports(path, lines, sources.has) : [],
      });
    }
  }
}

/** Names without a part of the file of their own: parameters, type parameters and those of one function. */
const ONLY_A_NAME = /^local |[)\]]$/;
const PYTHON_MODULE = /__init__:$/;
/** What stands for a whole file or module. */
const MODULE = /\/$|__init__:$/;

function occurrencesOf(
  document: Document,
  producer: string,
  formOf: (symbol: string, range: SourceRange) => UseForm,
  lines: readonly string[],
): IndexedOccurrence[] {
  const inUtf16 = columnConverter(document.positionEncoding, producer, lines);
  const found = new Map<string, IndexedOccurrence>();
  for (const { range: position, symbol, symbolRoles: role, enclosingRange } of document.occurrences) {
    const range = sourceRange(position, inUtf16);
    if (!range || !symbol) continue;
    const defines = (role & SymbolRole.Definition) !== 0;
    const key = `${range.join(',')},${symbol}`;
    const same = found.get(key);
    if (same && (same.defines || !defines)) continue;
    const occurrence: IndexedOccurrence = { range, symbol, defines, form: 'reference' };
    if (defines && !ONLY_A_NAME.test(symbol))
      occurrence.body =
        sourceRange(enclosingRange, inUtf16) ??
        (MODULE.test(symbol) ? [0, 0, lines.length - 1, lines.at(-1)!.length] : declarationExtent(lines, range));
    else if (!defines) occurrence.form = formByRole(role) ?? formOf(symbol, range);
    found.set(key, occurrence);
  }
  return [...found.values()].sort(inSourceOrder);
}

/** A C prototype publishes a function that another file defines. */
const formByRole = (role: number): UseForm | undefined =>
  role & SymbolRole.Import ? 'import' : role & SymbolRole.ForwardDefinition ? 'export' : undefined;

type ColumnConverter = (line: number, column: number) => number;

/** SCIP leaves out the end line when it is the start line. */
function sourceRange(values: readonly number[], inUtf16: ColumnConverter): SourceRange | null {
  if (values.length !== 3 && values.length !== 4) return null;
  const startLine = values[0]!;
  const endLine = values.length === 4 ? values[2]! : startLine;
  return [startLine, inUtf16(startLine, values[1]!), endLine, inUtf16(endLine, values.at(-1)!)];
}

/** Indexers count columns in the units of their own language. */
function columnConverter(encoding: PositionEncoding, producer: string, lines: readonly string[]): ColumnConverter {
  const bytes = encoding === PositionEncoding.UTF8CodeUnitOffsetFromLineStart;
  // These versions count UTF-16 units without saying so.
  const isUtf16 =
    encoding === PositionEncoding.UTF16CodeUnitOffsetFromLineStart || /^scip-python 0\.7\.[45]$/.test(producer);
  if (isUtf16) return (_line, column) => column;
  return (line, column) => {
    const text = lines[line] ?? '';
    // Characters of one unit in every encoding.
    if (/^[\0-\x7f]*$/.test(text.slice(0, column))) return column;
    return bytes ? Buffer.from(text).subarray(0, column).toString().length : [...text].slice(0, column).join('').length;
  };
}

function declaredBy({ symbols }: Document): Map<string, DeclaredSymbol> {
  const declared = new Map<string, DeclaredSymbol>();
  for (const { symbol, documentation, kind, enclosingSymbol } of symbols) {
    if (declared.has(symbol)) continue;
    declared.set(symbol, {
      documentation: documentation.join('\n') || null,
      ...(kind && { kind }),
      ...(enclosingSymbol && { enclosingSymbol }),
    });
  }
  return declared;
}
