export { refs } from './navigation/refs.js';
export { map } from './map/map.js';
export { mutualParts } from './map/parts.js';
export { dead } from './cleanup/dead.js';
export { outline } from './navigation/outline.js';
export { architecture, architectureFindingIdentities } from './graph/architecture.js';
export { trace, traceBetween } from './navigation/trace.js';
export { code } from './navigation/code.js';

export type { RefResult, RelatedMember } from './navigation/refs.js';
export type { ConnectedFile, Declared, FileMap } from './map/file-map.js';
export type { MapStart, PartsMap } from './map/map.js';
export type { MapOffer } from './map/offers.js';
export type { MapLink, MapPart, MutualParts } from './map/parts.js';
export type { UnusedDeclaration, UnusedFile } from './cleanup/unused.js';
export type { OutlineNode } from './navigation/outline.js';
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
export type { Trace, TraceBetween, TraceNode, TraceOptions } from './navigation/trace.js';
export type { CodeResult, SourceCode } from './navigation/code.js';
export type { DeadCode, MentionedFile } from './cleanup/dead.js';
export type { Removable, RemovableDeclaration, RemovableFile } from './cleanup/removable.js';
export { health } from './health/health.js';
export type { HealthOptions, HealthReport } from './health/health.js';
export { review } from './health/review.js';
export type { FunctionChange, ReviewFinding, ReviewOptions, ReviewReport } from './health/review.js';
export type { Finding, FindingRule, FindingSite } from './health/finding.js';
export { compareFunctions, nearCopies, similarTo } from './health/similar.js';
export type { ComparedFunction, ComparedLine, Comparison, Resemblance, SimilarOptions } from './health/similar.js';
export type { Copy, CopyGroup } from './health/copies.js';
export type { SharedCalls } from './health/shared-calls.js';
