import {
  createObservationIdentity,
  OBSERVATION_RECEIPT_SCHEMA_VERSION,
  type ObservationReceiptV2,
  type ObservationSourceFact,
  type ObservationSourceKind,
  type ObservationStabilityProof,
} from '../domain/observation-receipt.js';
import { resolveGitWorktreeContext, type GitWorktreeContext } from '../platform/git-worktree.js';
import type { ScipDatabase } from '../storage/db.js';
import { currentCliDatabase, resolveProjectRoot } from './cli-context.js';

export interface ObservationReceiptInput {
  projectRoot: string;
  observedAt?: Date;
  db?: Pick<ScipDatabase, 'generation' | 'config'>;
  gitContext?: GitWorktreeContext;
  /** What the producer read. Without it, whatever this input describes. */
  observedSourceKinds?: readonly ObservationSourceKind[];
}

/** Say which index, and which checkout if the working tree was read too, a result came from. */
export function buildObservationReceipt({
  projectRoot,
  observedAt = new Date(),
  db,
  gitContext,
  observedSourceKinds,
}: ObservationReceiptInput): ObservationReceiptV2 {
  const git =
    gitContext ??
    (observedSourceKinds?.includes('live-workspace') ? resolveGitWorktreeContext(projectRoot) : undefined);
  const facts = observedFacts(db, git);
  const sources = observedSources(facts, observedSourceKinds);
  return {
    schemaVersion: OBSERVATION_RECEIPT_SCHEMA_VERSION,
    observedAt: observedAt.toISOString(),
    facts,
    observedSources: sources.map(({ fact }) => fact),
    stabilityProofs: sources.map(({ fact, proof }) => ({ source: fact.kind, kind: proof })),
    ...(git && {
      diagnostics: {
        ...(git.headCommit && { headCommit: git.headCommit }),
        ...(git.treeOid && { treeOid: git.treeOid }),
      },
    }),
  };
}

function observedFacts(
  db: ObservationReceiptInput['db'],
  git: GitWorktreeContext | undefined,
): ObservationReceiptV2['facts'] {
  const domain = db?.config.collaborationDomainId;
  return {
    ...(domain && {
      collaborationDomain: createObservationIdentity('scip-query:collaboration-domain', 1, domain),
    }),
    ...(git && { workspaceInstance: createObservationIdentity('scip-query:workspace-instance', 1, git.worktreeId) }),
    ...(db && {
      index: {
        generation: createObservationIdentity('scip-query:index-generation', 1, db.generation.identity),
        source: db.generation.record ? 'immutable' : 'legacy',
      },
    }),
  };
}

interface ObservedSource {
  fact: ObservationSourceFact;
  proof: ObservationStabilityProof['kind'];
}

/** The working tree may change while a command reads it, so only an index can prove that it held still. */
function observedSources(
  { index, workspaceInstance }: ObservationReceiptV2['facts'],
  kinds: readonly ObservationSourceKind[] | undefined,
): ObservedSource[] {
  const read = (kind: ObservationSourceKind) => !kinds || kinds.includes(kind);
  const sources: ObservedSource[] = [];
  if (index && read('index-generation'))
    sources.push({
      fact: { kind: 'index-generation', identity: index.generation },
      proof: index.source === 'immutable' ? 'immutable' : 'not-established',
    });
  if (workspaceInstance && read('live-workspace'))
    sources.push({ fact: { kind: 'live-workspace', identity: workspaceInstance }, proof: 'not-established' });
  if (kinds?.includes('process') || !sources.length)
    sources.push({ fact: { kind: 'process' }, proof: 'not-established' });
  return sources;
}

/** The index a decision such as a suppression was based on, and the commit checked out at the time. */
export function currentCliIndexGenerationObservationReceipt(): ObservationReceiptV2 {
  const db = currentCliDatabase();
  if (!db) return buildObservationReceipt({ projectRoot: resolveProjectRoot(), observedSourceKinds: ['process'] });
  const { projectRoot } = db.config;
  return buildObservationReceipt({
    projectRoot,
    db,
    gitContext: resolveGitWorktreeContext(projectRoot),
    observedSourceKinds: ['index-generation'],
  });
}
