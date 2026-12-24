import {
  SUPPRESSION_REASON_CODES,
  type FindingSuppression,
  type SuppressionCounterevidence,
  type SuppressionDecision,
} from './config-types.js';

/** What an accepted finding rests on: the content of every file it is in. */
interface FindingInFiles {
  files: readonly string[];
}

interface Today {
  now: number;
  contentHash(path: string): string | undefined;
}

export type SuppressionVerdict =
  | { kind: 'accepted' }
  | { kind: 'expired' | 'outdated' | 'incomplete'; reasons: string[] };

const AUTOMATIC_SUPPRESSION_BURST_LIMIT = 100;
const AUTOMATIC_SUPPRESSION_RATIO_MINIMUM_FINDINGS = 25;
const AUTOMATIC_SUPPRESSION_RATIO_LIMIT = 0.9;

export function automaticSuppressionRateIsAnomalous(accepted: number, total: number): boolean {
  return (
    accepted > AUTOMATIC_SUPPRESSION_BURST_LIMIT ||
    (total >= AUTOMATIC_SUPPRESSION_RATIO_MINIMUM_FINDINGS && accepted / total > AUTOMATIC_SUPPRESSION_RATIO_LIMIT)
  );
}

export function isSuppressionDecision(value: unknown): value is SuppressionDecision {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const decision = value as Partial<SuppressionDecision>;
  return (
    validSuppressionDecisionPolicy(decision) &&
    validSuppressionDecisionEvidence(decision) &&
    validSuppressionInvalidation(decision)
  );
}

function validSuppressionDecisionPolicy(decision: Partial<SuppressionDecision>): boolean {
  return (
    decision.kind === 'automated-adjudication' &&
    decision.policyVersion === 1 &&
    (decision.decidedBy === 'agent' || decision.decidedBy === 'human') &&
    SUPPRESSION_REASON_CODES.includes(decision.reasonCode as (typeof SUPPRESSION_REASON_CODES)[number])
  );
}

function validSuppressionDecisionEvidence(decision: Partial<SuppressionDecision>): boolean {
  return (
    Array.isArray(decision.evidence) &&
    decision.evidence.length > 0 &&
    decision.evidence.every(isSuppressionCounterevidence)
  );
}

function validSuppressionInvalidation(decision: Partial<SuppressionDecision>): boolean {
  return (
    Boolean(decision.invalidateOn) &&
    typeof decision.invalidateOn === 'object' &&
    typeof decision.invalidateOn.targetContentChange === 'boolean' &&
    typeof decision.invalidateOn.detectorMajorChange === 'boolean'
  );
}

/** Whether a record still accepts a finding, given the files as they are. */
export function judgeSuppression(
  { expiresAt, decision }: FindingSuppression,
  { files }: FindingInFiles,
  { now, contentHash }: Today,
): SuppressionVerdict {
  if (expiresAt && !(Date.parse(expiresAt) > now)) return { kind: 'expired', reasons: [`It ran until ${expiresAt}.`] };
  if (!isSuppressionDecision(decision))
    return { kind: 'incomplete', reasons: ['It does not record what it rests on. Write it again with suppress.'] };
  const recorded = new Map(
    decision.evidence.flatMap(({ kind, referent, contentHash: hash }) => (kind === 'graph' ? [] : [[referent, hash]])),
  );
  const changed = [...recorded].flatMap(([file, hash]) => (hash === contentHash(file) ? [] : [file]));
  if (changed.length > 0) return { kind: 'outdated', reasons: [`Changed since: ${changed.join(', ')}.`] };
  const missing = [...new Set(files)].filter((file) => !recorded.has(file));
  if (missing.length > 0)
    return { kind: 'incomplete', reasons: [`The finding is also in ${missing.join(', ')}, which it does not cover.`] };
  return { kind: 'accepted' };
}

function isSuppressionCounterevidence(value: unknown): value is SuppressionCounterevidence {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const evidence = value as Partial<SuppressionCounterevidence>;
  return validCounterevidenceClaim(evidence) && validCounterevidenceVersion(evidence);
}

function validCounterevidenceClaim(evidence: Partial<SuppressionCounterevidence>): boolean {
  return (
    (evidence.kind === 'source' ||
      evidence.kind === 'config' ||
      evidence.kind === 'test' ||
      evidence.kind === 'graph') &&
    typeof evidence.referent === 'string' &&
    evidence.referent.trim() !== '' &&
    typeof evidence.claim === 'string' &&
    evidence.claim.trim() !== ''
  );
}

function validCounterevidenceVersion(evidence: Partial<SuppressionCounterevidence>): boolean {
  return (
    (evidence.contentHash === undefined || /^[a-f0-9]{64}$/u.test(evidence.contentHash)) &&
    (evidence.generation === undefined || (typeof evidence.generation === 'string' && evidence.generation.length > 0))
  );
}
