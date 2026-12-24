/** A contiguous changed line span within one file, as parsed from a diff. */
export interface ChangedLineRange {
  file: string;
  startLine: number;
  endLine: number;
}
