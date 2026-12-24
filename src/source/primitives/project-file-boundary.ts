/**
 * Source-facing facade for the host filesystem project-file proof.
 *
 * Query, analysis, and augmentation modules depend on the source boundary;
 * this facade keeps the platform mechanism behind that architectural owner.
 */
export {
  InputTooLargeError,
  isMissingProjectFileError,
  projectFileExists,
  readProjectFile,
  readProjectFileText,
} from '../../platform/project-files.js';
export { normalizeSafeProjectRelativePath, UnsafeProjectPathError } from '../../domain/path-normalization.js';
