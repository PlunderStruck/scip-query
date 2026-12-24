/**
 * Source-facing facade for the host filesystem project-file proof.
 *
 * Query, analysis, and augmentation modules depend on the source boundary;
 * this facade keeps the platform mechanism behind that architectural owner.
 */
export { isMissingProjectFileError, projectFileExists, readProjectFileText } from '../platform/project-files.js';
