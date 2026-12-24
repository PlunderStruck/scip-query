import type { CircleCut } from '../graph/circle-cuts.js';

export interface FindingSite {
  file: string;
  /** One-based, like the lines an editor shows. */
  line: number;
  name?: string;
}

export type FindingRule =
  | 'broken-dependency'
  | 'architecture'
  | 'dependency-cycle'
  | 'duplication'
  | 'crap'
  | 'unfinished'
  | 'complexity';

export interface Finding {
  id: string;
  rule: FindingRule;
  /** `derived` follows from the code alone. Whether a `candidate` is a problem depends on what the code is for. */
  evidence: 'derived' | 'candidate';
  summary: string;
  sites: FindingSite[];
  /** Larger is worse. Comparable only between findings of the same rule. */
  score: number;
  details: string[];
  /** Every file of a circle, of which `sites` have only the shortest way around. */
  files?: string[];
  /** Imports of a circle whose removal leaves none, the most telling first. */
  cuts?: CircleCut[];
}

/** Most certain first. */
export const FINDING_RULES: readonly FindingRule[] = [
  'broken-dependency',
  'architecture',
  'dependency-cycle',
  'complexity',
  'crap',
  'unfinished',
  'duplication',
];

export const byImportance = (left: Finding, right: Finding): number =>
  FINDING_RULES.indexOf(left.rule) - FINDING_RULES.indexOf(right.rule) ||
  right.score - left.score ||
  left.id.localeCompare(right.id);
