import { batches } from '../../storage/db.js';
import { groupBy } from '../../domain/group-by.js';
import { resolveGitCommit } from '../../platform/git-worktree.js';
import type { ScipDatabase } from '../../storage/db.js';
import { projectImports, type FileImport } from '../../storage/file-imports.js';
import {
  complexityPoints,
  functionsIn,
  functionsWhere,
  isUnnamed,
  type FunctionRow,
} from '../../storage/function-rows.js';
import { isModuleHierarchyFile } from '../graph/boundary-parts.js';
import { loadCycles, type DependencyCycle } from '../graph/cycles.js';
import { closestCopies, LEAST_COPIED_TOKENS, NEAR_COPY } from './copies.js';
import { affectedFiles, type AffectedFile } from './affected-files.js';
import { changesSince, factsAt } from './base-facts.js';
import { functionCoverage, type CoverageUse } from './coverage.js';
import { byImportance, type Finding } from './finding.js';
import {
  architectureFindings,
  brokenImportFindings,
  complexityFindings,
  cycleFinding,
  duplicationFindings,
  groupByShape,
  isComplex,
  nearCopyFinding,
  riskFindings,
  sameCallsFinding,
  unfinishedFindings,
} from './findings.js';
import { engineDocuments } from './health.js';
import { functionsWithSameCalls } from './shared-calls.js';
import { declarationOf } from './similar.js';
import { SourceScope, type SourceSelection } from '../../analysis/source-roles.js';
import { unbuiltImports } from './unbuilt-imports.js';
import { judgeSuppressions, type SuppressionDecision } from './suppressions.js';

export interface ReviewOptions extends SourceSelection {
  /** The commit to compare the working tree with. `HEAD` unless given. */
  base?: string;
  /** The `coverage-final.json` of a test run. */
  coverage?: string;
}

/** `same`: it was there before, in code that changed. */
export type FindingChange = 'new' | 'worse' | 'same' | 'fixed';

export interface ReviewFinding extends Finding {
  change: FindingChange;
}

export interface FunctionChange {
  /** `moved`: the same body under another name or in another file. */
  change: 'added' | 'changed' | 'moved' | 'removed';
  before?: FunctionRow;
  after?: FunctionRow;
}

export interface ReviewReport {
  /** The commit compared with. */
  base: string;
  /** Changed TypeScript and JavaScript files that the review covers. */
  files: string[];
  /** Other changed files. */
  otherFiles: string[];
  functions: FunctionChange[];
  findings: ReviewFinding[];
  /** New or worse findings that follow from the code alone and that nobody accepted. */
  blocking: string[];
  suppressions: SuppressionDecision[];
  /** Unchanged files that use a declaration the change touched. */
  affected: AffectedFile[];
  /** Present when a coverage report was given. */
  coverage?: CoverageUse;
}

/** What a change did to the functions, imports and declared architecture of a project. */
export function review(db: ScipDatabase, { base = 'HEAD', coverage, ...selection }: ReviewOptions = {}): ReviewReport {
  const { projectRoot, architecture } = db.config;
  const commit = resolveGitCommit(projectRoot, base);
  const changes = changesSince(projectRoot, commit);
  const scope = new SourceScope(db, selection, changes.all);
  const everyImport = projectImports(db);
  const before = factsAt(projectRoot, changes, everyImport);
  const present = engineDocuments(db).map(({ path }) => path);
  const isPresent = new Set(present);
  const sources = new Set([...present, ...before.files]);
  const files = changes.all.filter((file) => sources.has(file) && scope.has(file));
  const imports = scope.importsAmong(everyImport);
  const oldImports = scope.importsAmong(before.imports);
  const functions = functionChanges(
    before.functions.filter(({ file }) => scope.has(file)),
    functionsIn(db, files),
  );
  const unbuilt = unbuiltImports(projectRoot, [...oldImports, ...imports]);
  const isBuilt = (one: FileImport): boolean => !unbuilt.has(one);
  const isChanged = new Set(files);
  const touchesChange = ({ sites }: Finding): boolean =>
    sites.length === 0 || sites.some(({ file }) => isChanged.has(file));
  const compared = (former: readonly Finding[], now: readonly Finding[]): ReviewFinding[] =>
    comparedFindings(former, now).filter((finding) => finding.change !== 'same' || touchesChange(finding));
  const tested = coverage ? functionCoverage(db, files, coverage) : undefined;
  const onlyConnects = (file: string): boolean => isModuleHierarchyFile(db, file);
  const findings = [
    ...complexityChanges(db, functions),
    ...unfinishedChanges(functions),
    ...duplicationChanges(db, functions, scope),
    ...alreadyThere(db, functions, scope),
    ...compared(brokenImportFindings(oldImports.filter(isBuilt)), brokenImportFindings(imports.filter(isBuilt))).map(
      (finding) => withFormerTarget(finding, oldImports),
    ),
    ...cycleChanges(scope.loadsAmong(before.imports), scope.loadsAmong(everyImport), scope),
    ...compared(
      architectureFindings(before.files, before.imports, architecture, onlyConnects),
      architectureFindings(present, everyImport, architecture, onlyConnects),
    ),
    ...riskFindings(tested?.rows ?? []).map((finding) => ({
      ...finding,
      change: 'same' as const,
    })),
  ].sort((left, right) => CHANGE_ORDER[left.change] - CHANGE_ORDER[right.change] || byImportance(left, right));
  const open = findings.filter(({ change }) => change !== 'fixed');
  const { decisions, accepted } = judgeSuppressions(db, open);
  return {
    base: commit,
    files,
    otherFiles: changes.all.filter((file) => !isChanged.has(file)),
    functions,
    findings,
    blocking: open
      .filter(({ id, evidence, change }) => evidence === 'derived' && change !== 'same' && !accepted.has(id))
      .map(({ id }) => id),
    suppressions: decisions,
    affected: affectedFiles(
      db,
      commit,
      { judged: files.filter((file) => isPresent.has(file)), all: changes.all },
      new Set(functions.flatMap(({ after }) => after?.symbolId ?? [])),
    ),
    ...(tested ? { coverage: tested.use } : {}),
  };
}

const CHANGE_ORDER: Record<FindingChange, number> = { new: 0, worse: 1, same: 2, fixed: 3 };

/** Bodies shorter than this say too little to recognise a function that moved under another name. */
const LEAST_MOVED_TOKENS = 12;

function functionChanges(before: readonly FunctionRow[], after: readonly FunctionRow[]): FunctionChange[] {
  const removed: FunctionRow[] = [];
  const added: FunctionRow[] = [];
  const changed: FunctionChange[] = [];
  const placeOf = ({ file, name }: FunctionRow): string => `${file}\n${name}`;
  const old = groupBy(before, placeOf);
  for (const [place, group] of groupBy(after, placeOf)) {
    const { left, right } = withoutEqual(old.get(place) ?? [], group);
    old.delete(place);
    const pairs = Math.min(left.length, right.length);
    for (let at = 0; at < pairs; at++) changed.push({ change: 'changed', before: left[at]!, after: right[at]! });
    removed.push(...left.slice(pairs));
    added.push(...right.slice(pairs));
  }
  for (const group of old.values()) removed.push(...group);
  const moved: FunctionChange[] = [];
  for (const row of [...added]) {
    const from = removed.findIndex(
      ({ body, tokens, name }) => body === row.body && (name === row.name || tokens >= LEAST_MOVED_TOKENS),
    );
    if (from === -1) continue;
    moved.push({ change: 'moved', before: removed.splice(from, 1)[0]!, after: row });
    added.splice(added.indexOf(row), 1);
  }
  return [
    ...changed,
    ...moved,
    ...added.map((row): FunctionChange => ({ change: 'added', after: row })),
    ...removed.map((row): FunctionChange => ({ change: 'removed', before: row })),
  ].sort((left, right) => {
    const [one, other] = [left.after ?? left.before!, right.after ?? right.before!];
    return one.file.localeCompare(other.file) || one.startLine - other.startLine;
  });
}

/** Leaves out functions that are in both lists, token for token. */
function withoutEqual(
  before: readonly FunctionRow[],
  after: readonly FunctionRow[],
): { left: FunctionRow[]; right: FunctionRow[] } {
  const left = [...before];
  const right = after.filter(({ whole }) => {
    const at = left.findIndex((row) => row.whole === whole);
    if (at !== -1) left.splice(at, 1);
    return at === -1;
  });
  return { left, right };
}

function complexityChanges(db: ScipDatabase, functions: readonly FunctionChange[]): ReviewFinding[] {
  return functions.flatMap(({ before, after }) => {
    if (after && isComplex(after)) {
      const [finding] = complexityFindings([after], (row) => complexityPoints(db, row));
      const grew = before && (after.cyclomatic > before.cyclomatic || after.cognitive > before.cognitive);
      const wasComplex = before && isComplex(before);
      return {
        ...finding!,
        summary:
          grew || (before && !wasComplex)
            ? `${finding!.summary}, up from ${before.cyclomatic} and ${before.cognitive}`
            : finding!.summary,
        change: !wasComplex ? 'new' : grew ? 'worse' : 'same',
      };
    }
    if (!before || !isComplex(before)) return [];
    const [finding] = complexityFindings([before]);
    return {
      ...finding!,
      summary: `${finding!.summary}${after ? `, now ${after.cyclomatic} and ${after.cognitive}` : ', now gone'}`,
      change: 'fixed',
    };
  });
}

const unfinishedChanges = (functions: readonly FunctionChange[]): ReviewFinding[] =>
  functions.flatMap(({ change, before, after }) =>
    change === 'moved'
      ? []
      : comparedFindings(unfinishedFindings(before ? [before] : []), unfinishedFindings(after ? [after] : [])),
  );

/** Copies of functions the change touched, among them and among all the others. */
function duplicationChanges(
  db: ScipDatabase,
  functions: readonly FunctionChange[],
  scope: SourceScope,
): ReviewFinding[] {
  const isLong = (row: FunctionRow | undefined): row is FunctionRow =>
    row !== undefined && row.tokens >= LEAST_COPIED_TOKENS;
  const touched = functions.filter(({ change }) => change !== 'moved');
  const added = touched.flatMap(({ after }) => (isLong(after) ? after : []));
  const removed = touched.flatMap(({ before }) => (isLong(before) ? before : []));
  const now = groupByShape(functionsShaped(db, [...added, ...removed]).filter(({ file }) => scope.covers(file)));
  const addedIds = new Set(added.map(({ id }) => id));
  const findings: ReviewFinding[] = [];
  for (const shape of new Set([...added, ...removed].map((row) => row.shape))) {
    const present = now.get(shape) ?? [];
    const former = [...present.filter(({ id }) => !addedIds.has(id)), ...removed.filter((row) => row.shape === shape)];
    if (present.length > 1)
      findings.push({
        ...duplicationFindings([present])[0]!,
        change: former.length < 2 ? 'new' : present.length > former.length ? 'worse' : 'same',
      });
    else if (former.length > 1) findings.push({ ...duplicationFindings([former])[0]!, change: 'fixed' });
  }
  return findings;
}

/** What new functions repeat of code that was there: whole functions, or the calls another one makes. */
function alreadyThere(db: ScipDatabase, functions: readonly FunctionChange[], scope: SourceScope): ReviewFinding[] {
  const added = functions.flatMap(({ change, after }) => (change === 'added' && !isUnnamed(after!) ? after! : []));
  const isNew = new Set(added.map(({ id }) => id));
  const isNewSymbol = new Set(added.map(({ symbolId }) => symbolId));
  const covers = (file: string): boolean => scope.covers(file);
  const long = added.filter(({ tokens }) => tokens >= LEAST_COPIED_TOKENS);
  const closest = closestCopies(db, long, covers, NEAR_COPY).map((copies) =>
    copies.find(({ row }) => !isNew.has(row.id)),
  );
  return [
    ...long.flatMap((row, at) => {
      const copy = closest[at];
      // Functions without any difference are reported by their shape.
      return copy && copy.alike < 1 ? nearCopyFinding(row, copy) : [];
    }),
    ...added.flatMap((row) => {
      const declared = declarationOf(db, row);
      const others = declared
        ? functionsWithSameCalls(db, declared, covers).filter(({ caller }) => !isNewSymbol.has(caller.symbolId))
        : [];
      return others.length > 0 ? sameCallsFinding(row, others) : [];
    }),
  ].map((finding) => ({ ...finding, change: 'new' }));
}

function functionsShaped(db: ScipDatabase, like: readonly FunctionRow[]): FunctionRow[] {
  const shapes = [...new Set(like.map(({ shape }) => shape))];
  const rows: FunctionRow[] = [];
  for (const batch of batches(shapes)) {
    rows.push(...functionsWhere(db, `f.shape_hash IN (${batch.map(() => '?').join(',')})`, ...batch));
  }
  return rows;
}

/** Circles are the same one when they share a file. Those a change left as they were are not reported. */
function cycleChanges(
  before: readonly FileImport[],
  after: readonly FileImport[],
  scope: SourceScope,
): ReviewFinding[] {
  const covered = ({ files }: DependencyCycle): boolean => files.some((file) => scope.covers(file));
  const [former, present] = [loadCycles(before).filter(covered), loadCycles(after).filter(covered)];
  const shares = (one: DependencyCycle) => (other: DependencyCycle) =>
    one.files.some((file) => other.files.includes(file));
  const known = new Set(before.map(({ file, target }) => `${file}\n${target}`));
  return [
    ...present.flatMap((cycle): ReviewFinding[] => {
      const earlier = former.filter(shares(cycle));
      const largest = Math.max(0, ...earlier.map(({ files }) => files.length));
      if (cycle.files.length <= largest) return [];
      const members = new Set(cycle.files);
      const closing = after.filter(
        ({ file, target }) => target && members.has(file) && members.has(target) && !known.has(`${file}\n${target}`),
      );
      return [
        {
          ...cycleFinding(cycle),
          details: closing.map(({ file, line, target }) => `${file}:${line + 1} now imports ${target}`),
          change: largest === 0 ? 'new' : 'worse',
        },
      ];
    }),
    ...former
      .filter((cycle) => !present.some(shares(cycle)))
      .map((cycle): ReviewFinding => ({ ...cycleFinding(cycle), change: 'fixed' })),
  ];
}

function comparedFindings(before: readonly Finding[], after: readonly Finding[]): ReviewFinding[] {
  const former = new Map(before.map((finding) => [finding.id, finding]));
  const present = new Set(after.map(({ id }) => id));
  return [
    ...after.map((finding): ReviewFinding => {
      const earlier = former.get(finding.id);
      if (!earlier) return { ...finding, change: 'new' };
      const known = new Set(earlier.details);
      const fresh = finding.details.filter((detail) => !known.has(detail));
      return finding.score > earlier.score
        ? { ...finding, details: fresh, change: 'worse' }
        : { ...finding, change: 'same' };
    }),
    ...before.filter(({ id }) => !present.has(id)).map((finding): ReviewFinding => ({ ...finding, change: 'fixed' })),
  ];
}

function withFormerTarget(finding: ReviewFinding, before: readonly FileImport[]): ReviewFinding {
  if (finding.change !== 'new') return finding;
  const led = before.find(({ file, specifier }) => finding.id === `broken-dependency:${file}:${specifier}`);
  return led?.target
    ? { ...finding, evidence: 'derived', summary: `${finding.summary}; it led to ${led.target}` }
    : finding;
}
