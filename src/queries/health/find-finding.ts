import type { ScipDatabase } from '../../storage/db.js';
import type { Finding } from './finding.js';
import { health } from './health.js';
import { review } from './review.js';

/** The finding with this id, of the whole project or of the changes since a commit. */
export function findingWithId(db: ScipDatabase, id: string, base?: string): Finding | undefined {
  const everything = { includeTests: true, includeGenerated: true };
  const withId = (findings: readonly Finding[]): Finding | undefined => findings.find((finding) => finding.id === id);
  const known = withId(health(db, everything).findings);
  if (known) return known;
  try {
    return withId(review(db, { ...everything, base }).findings.filter(({ change }) => change !== 'fixed'));
  } catch (error) {
    if (base !== undefined) throw error;
    // Without Git or a commit there are no changes to look at.
    return undefined;
  }
}
