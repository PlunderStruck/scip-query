import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { FindingSuppression } from '../../domain/config-types.js';
import {
  automaticSuppressionRateIsAnomalous,
  evaluateSuppressionAdjudication,
  type SuppressionAdjudicationResult,
} from '../../domain/suppression-adjudication.js';
import { readProjectFile } from '../../platform/project-files.js';
import type { ScipDatabase } from '../../storage/db.js';
import { suppressionIdentity } from '../../storage/suppression-store.js';
import type { Finding } from './finding.js';

export interface SuppressionDecision {
  id?: string;
  check?: string;
  file?: string;
  outcome: SuppressionAdjudicationResult['kind'] | 'unmatched';
  reasons: string[];
}

interface SuppressionReport {
  decisions: SuppressionDecision[];
  /** Ids of the findings somebody accepted, with a reason that still holds. */
  accepted: ReadonlySet<string>;
}

/** Weighs what the project recorded about accepted findings against the findings and the code of today. */
export function judgeSuppressions(db: ScipDatabase, findings: readonly Finding[]): SuppressionReport {
  const { projectRoot } = db.config;
  const { suppressions, conflicts } = withoutRepeats(db.config.suppressions ?? []);
  const runtime = {
    now: Date.now(),
    contentHash(file: string): string | undefined {
      try {
        return createHash('sha256').update(readProjectFile(projectRoot, file)).digest('hex');
      } catch {
        return undefined;
      }
    },
  };
  const decisions = suppressions.map((suppression) =>
    conflicts.has(suppressionIdentity(suppression))
      ? decision(suppression, 'escalated', 'Two records say different things about it.')
      : judge(suppression, findings, runtime),
  );
  const accepted = decisions.filter(({ outcome }) => outcome === 'accepted');
  if (automaticSuppressionRateIsAnomalous(accepted.length, findings.length))
    for (const one of accepted) {
      one.outcome = 'escalated';
      one.reasons = ['So many findings are suppressed that the rules themselves need a review.'];
    }
  return {
    decisions,
    accepted: new Set(decisions.flatMap(({ outcome, id }) => (outcome === 'accepted' && id ? id : []))),
  };
}

function judge(
  suppression: FindingSuppression,
  findings: readonly Finding[],
  runtime: Parameters<typeof evaluateSuppressionAdjudication>[2],
): SuppressionDecision {
  const finding = findings.find(({ id }) => id === suppression.id);
  if (!finding) return decision(suppression, 'unmatched', 'No finding here has this id.');
  const { check, file, expiresAt } = suppression;
  if ((check && check !== finding.rule) || (file && !finding.sites.some((site) => site.file === file)))
    return decision(suppression, 'escalated', 'It names another rule or file than the finding.');
  if (expiresAt && !Number.isFinite(Date.parse(expiresAt)))
    return decision(suppression, 'escalated', 'Its expiry is not a date.');
  const result = evaluateSuppressionAdjudication(
    suppression,
    {
      id: finding.id,
      check: finding.rule,
      evidence: finding.evidence,
      actionTier: finding.evidence === 'derived' ? 'direct' : 'signal',
      file: finding.sites[0]?.file,
      targetFiles: finding.sites.map((site) => site.file),
    },
    runtime,
  );
  return decision(suppression, result.kind, ...(result.kind === 'accepted' ? [] : result.reasons));
}

const decision = (
  { id, check, file }: FindingSuppression,
  outcome: SuppressionDecision['outcome'],
  ...reasons: string[]
): SuppressionDecision => ({ id, check, file, outcome, reasons });

function withoutRepeats(records: readonly FindingSuppression[]): {
  suppressions: FindingSuppression[];
  conflicts: Set<string>;
} {
  const known = new Map<string, FindingSuppression>();
  const conflicts = new Set<string>();
  for (const record of records) {
    const identity = suppressionIdentity(record);
    const earlier = known.get(identity);
    if (earlier && !isDeepStrictEqual(earlier, record)) conflicts.add(identity);
    else known.set(identity, record);
  }
  return { suppressions: [...known.values()], conflicts };
}
