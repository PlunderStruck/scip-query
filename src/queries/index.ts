export { refs } from './navigation/refs.js';
export { deps, rdeps } from './navigation/deps.js';
export { system } from './navigation/system.js';
export { dead } from './cleanup/dead.js';
export { outline } from './navigation/outline.js';
export { cycles } from './graph/cycles.js';
export { analyzeArchitectureGraph, architecture, architectureFindingIdentities } from './graph/architecture.js';
export { callGraph } from './navigation/call-graph.js';
export { affected } from './graph/affected.js';
export { cleanupPlan } from './cleanup/cleanup-plan.js';
export { coChange } from './cleanup/co-change.js';
export { repositoryContext } from './impact/context.js';
export { checkArchitectureBaseline } from './graph/architecture-baseline.js';
export { createBaseContentReader, readBaseContents } from './impact/base-content.js';
export { diffImpact, diffImpactPlan } from './impact/diff-impact.js';
export { code, codeBatch } from './navigation/code.js';

export type { RefResult } from './navigation/refs.js';
export type { DepResult } from './navigation/deps.js';
export type { SystemLink, SystemMap, SystemPart } from './navigation/system.js';
export type { UnusedCode, UnusedDeclaration, UnusedFile } from './cleanup/unused.js';
export type { OutlineNode } from './navigation/outline.js';
export type { CycleStep, DependencyCycle } from './graph/cycles.js';
export type {
  ArchitectureAmbiguousFile,
  ArchitectureBoundaryEdge,
  ArchitectureBoundarySummary,
  ArchitectureCoverage,
  ArchitectureCycle,
  ArchitectureFileEdge,
  ArchitecturePolicyStatus,
  ArchitectureReciprocalPair,
  ArchitectureReport,
} from './graph/architecture.js';
export type { CallGraphEvidenceRow, CallGraphResult } from './navigation/call-graph.js';
export type {
  CodeBatchEntry,
  CodeBatchResult,
  CodeFileCoverage,
  CodeFileDefinitionLedgerEntry,
  CodeFileMemberMode,
  CodeRangeCoverage,
  CodeResolutionCandidate,
  CodeResult,
  CodeSelectorKind,
  CodeSelectorStatus,
} from './navigation/code.js';
export type { LiteralValue } from './navigation/literal-values.js';
export type { AffectedResult } from './graph/affected.js';
export type { CleanupPlan, PlannedDeclaration, PlannedFile } from './cleanup/cleanup-plan.js';
export type { CoChange, CoChangeOptions, CoChangePair } from './cleanup/co-change.js';
export type {
  ContextEdge,
  ContextExport,
  ContextOptions,
  FileContext,
  ModuleContext,
  RepositoryContext,
  SymbolContext,
} from './impact/context.js';
export type { BaseContentReader, BaseContentResult, BaseContentsLookupOptions } from './impact/base-content.js';
export type { DiffImpactPlan, DiffImpactResult } from './impact/diff-impact.js';
export { health } from './health/health.js';
export type { HealthOptions, HealthReport } from './health/health.js';
export { review } from './health/review.js';
export type { FunctionChange, ReviewFinding, ReviewOptions, ReviewReport } from './health/review.js';
export type { Finding, FindingRule, FindingSite } from './health/finding.js';
export { compareFunctions, nearCopies, similarTo } from './health/similar.js';
export type { ComparedFunction, ComparedLine, Comparison, Resemblance, SimilarOptions } from './health/similar.js';
export type { Copy, CopyGroup } from './health/copies.js';
export type { SharedCalls } from './health/shared-calls.js';
