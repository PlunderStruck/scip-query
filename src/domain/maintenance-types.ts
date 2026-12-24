/** What made an index update run. */
export type RefreshTriggerKind = 'manual-cli' | 'setup' | 'query' | 'unknown';

export interface RefreshTrigger {
  kind: RefreshTriggerKind;
  detail?: string;
}

/** The last time an index was brought up to date. */
export interface LastRefreshMetadata {
  trigger: RefreshTrigger;
  startedAt: string;
  durationMs: number;
  indexedFiles: number;
  removedFiles: number;
}
