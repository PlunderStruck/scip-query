import { validateArchitectureConfig } from '../domain/architecture-config.js';
import { existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { SUPPORTED_LANGUAGES } from '../domain/config-types.js';
import {
  CURRENT_PROJECT_CONFIG_SCHEMA_VERSION,
  currentProjectConfig,
  decodeProjectConfig,
  LEGACY_PROJECT_CONFIG_SCHEMA_VERSION,
  serializeCurrentProjectConfig,
  type CurrentProjectConfig,
  type DecodedProjectConfig,
} from '../domain/project-config.js';
import { isRecordObject } from '../domain/record-validation.js';
import { isSuppressionDecision } from '../domain/suppression-adjudication.js';
import type { ProjectConfig, SupportedLanguage } from '../domain/types.js';
import { compileBoundedRegExp } from '../platform/bounded-regexp.js';
import { readTextFileWithinLimit, SMALL_ARTIFACT_MAX_BYTES } from '../platform/bounded-file.js';
import {
  FileContentConflictError,
  mutateTextFileRevisionAware,
  type RevisionedTextSnapshot,
} from './revisioned-file.js';

const CONFIG_FILENAME = '.scipquery.json';

export { SUPPORTED_LANGUAGES };

export interface ConfigDiagnostic {
  level: 'error' | 'warning';
  path: string;
  message: string;
}

const ROOT_CONFIG_KEYS = new Set([
  '$schema',
  'schemaVersion',
  'collaborationDomainId',
  'languages',
  'indexerConcurrency',
  'indexer',
  'dbPath',
  'entryRoots',
  'suppressions',
  'declaredCouplings',
  'architecture',
]);

/** Settings of removed features. Projects that still have them keep working. */
const RETIRED_CONFIG_KEYS = new Set(['watch', 'semantic', 'locality', 'coverageContracts', 'docs']);
const RETIRED_INDEXER_KEYS = new Set([
  'pnpmWorkspaces',
  'projectMode',
  'projects',
  'maxWarmSessions',
  'workerIdleMs',
  'workerSoftMemoryMb',
  'workerHeapMb',
  'maxHeapMb',
]);
const ENTRY_ROOTS_CONFIG_KEYS = new Set(['pathPrefixes', 'files', 'symbolPatterns', 'qualifiedVars']);
const INDEXER_CONFIG_KEYS = new Set(SUPPORTED_LANGUAGES);
const INDEXER_OVERRIDE_CONFIG_KEYS = new Set(['configPath']);
const ARCHITECTURE_CONFIG_KEYS = new Set([
  'boundaries',
  'allowedDependencies',
  'requireCompletePolicy',
  'requireCompleteCoverage',
  'requireAcyclic',
  'requireResolvedBoundaries',
  'requireMinimalPolicy',
  'maxBoundaryFanOut',
  'maxBoundaryFiles',
  'testPaths',
]);
const ARCHITECTURE_BOUNDARY_CONFIG_KEYS = new Set(['name', 'paths', 'subUnits', 'maxFiles']);
const DECLARED_COUPLING_CONFIG_KEYS = new Set(['name', 'files', 'reason']);
const SUPPRESSION_CONFIG_KEYS = new Set(['id', 'check', 'file', 'reason', 'expiresAt', 'createdAt', 'decision']);
const SUPPRESSION_DECISION_KEYS = new Set([
  'kind',
  'reasonCode',
  'decidedBy',
  'policyVersion',
  'observation',
  'evidence',
  'invalidateOn',
]);
const SUPPRESSION_EVIDENCE_KEYS = new Set(['kind', 'referent', 'claim', 'contentHash', 'generation']);
const SUPPRESSION_INVALIDATION_KEYS = new Set(['targetContentChange', 'detectorMajorChange']);
/**
 * Load project config from .scipquery.json in the project root.
 * Returns defaults for anything not specified.
 */
export function loadProjectConfig(projectRoot: string): ProjectConfig {
  const configPath = join(projectRoot, CONFIG_FILENAME);

  if (!existsSync(configPath)) {
    return {};
  }

  let raw: string;
  try {
    raw = readTextFileWithinLimit(configPath, {
      maxBytes: SMALL_ARTIFACT_MAX_BYTES,
      inputKind: 'scip-query project config',
    });
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new Error(`unable to read ${CONFIG_FILENAME} at ${configPath}: ${reason}`, { cause: err });
  }
  return requireSupportedProjectConfig(decodeProjectConfig(raw), configPath, 'read').config;
}

export function validateProjectConfig(
  config: ProjectConfig,
  opts: { now?: Date; projectRoot?: string } = {},
): ConfigDiagnostic[] {
  const diagnostics: ConfigDiagnostic[] = [];
  reportUnknownConfigKeys(config, diagnostics);
  validateProjectHeaderConfig(config, diagnostics);
  validateClojureIndexerPath(config, diagnostics, opts);
  validateArchitectureConfig(config, diagnostics);
  validateDeclaredCouplings(config, diagnostics, opts);
  validateSuppressions(config, diagnostics, opts);
  return diagnostics;
}

function reportContainedConfigPath(
  diagnostics: ConfigDiagnostic[],
  path: string,
  value: string,
  projectRoot: string | undefined,
  messages: { outside: string; missing: string },
): void {
  if (!projectRoot) return;
  const resolved = resolve(projectRoot, value);
  const relativePath = relative(projectRoot, resolved);
  if (relativePath.startsWith('..') || isAbsolute(relativePath)) {
    diagnostics.push({ level: 'error', path, message: messages.outside });
    return;
  }
  if (!existsSync(resolved)) {
    diagnostics.push({ level: 'warning', path, message: messages.missing });
  }
}

function validateProjectHeaderConfig(config: ProjectConfig, diagnostics: ConfigDiagnostic[]): void {
  validateProjectSchemaHeader(config, diagnostics);
  if (
    config.collaborationDomainId !== undefined &&
    !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/iu.test(config.collaborationDomainId)
  ) {
    diagnostics.push({
      level: 'error',
      path: 'collaborationDomainId',
      message: 'Must be a lowercase or uppercase UUID v4 generated for this collaboration domain.',
    });
  }
  validateProjectLanguages(config, diagnostics);
  validateEntryRootPatterns(config, diagnostics);
  if (
    config.indexerConcurrency !== undefined &&
    (!Number.isInteger(config.indexerConcurrency) || config.indexerConcurrency <= 0)
  ) {
    diagnostics.push({
      level: 'error',
      path: 'indexerConcurrency',
      message: 'Must be a positive integer.',
    });
  }
}

function validateProjectSchemaHeader(config: ProjectConfig, diagnostics: ConfigDiagnostic[]): void {
  const configRecord = config as unknown as Record<string, unknown>;
  if (
    configRecord['schemaVersion'] !== undefined &&
    configRecord['schemaVersion'] !== CURRENT_PROJECT_CONFIG_SCHEMA_VERSION
  ) {
    diagnostics.push({
      level: 'error',
      path: 'schemaVersion',
      message: `Must be ${CURRENT_PROJECT_CONFIG_SCHEMA_VERSION}; unversioned and v${LEGACY_PROJECT_CONFIG_SCHEMA_VERSION} files are migrated while loading.`,
    });
  }
  if (
    configRecord['$schema'] !== undefined &&
    (typeof configRecord['$schema'] !== 'string' || configRecord['$schema'].trim() === '')
  ) {
    diagnostics.push({ level: 'error', path: '$schema', message: 'Must be a non-empty string.' });
  }
}

function validateProjectLanguages(config: ProjectConfig, diagnostics: ConfigDiagnostic[]): void {
  const supported = new Set(SUPPORTED_LANGUAGES);
  for (const [index, language] of (config.languages ?? []).entries()) {
    if (!supported.has(language)) {
      diagnostics.push({
        level: 'error',
        path: `languages[${index}]`,
        message: `Unsupported language: ${language}`,
      });
    }
  }
}

function validateEntryRootPatterns(config: ProjectConfig, diagnostics: ConfigDiagnostic[]): void {
  for (const [index, pattern] of (config.entryRoots?.symbolPatterns ?? []).entries()) {
    try {
      compileBoundedRegExp(pattern, `entryRoots.symbolPatterns[${index}]`);
    } catch (error) {
      diagnostics.push({
        level: 'error',
        path: `entryRoots.symbolPatterns[${index}]`,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }
}

function validateClojureIndexerPath(
  config: ProjectConfig,
  diagnostics: ConfigDiagnostic[],
  opts: { projectRoot?: string },
): void {
  const clojureIndexer = config.indexer?.clojure;
  if (clojureIndexer?.configPath !== undefined) {
    const path = 'indexer.clojure.configPath';
    if (typeof clojureIndexer.configPath !== 'string' || clojureIndexer.configPath.trim() === '') {
      diagnostics.push({ level: 'error', path, message: 'Config path must be a non-empty string.' });
    } else {
      reportContainedConfigPath(diagnostics, path, clojureIndexer.configPath, opts.projectRoot, {
        outside: 'Config path must stay inside the project root.',
        missing: `Clojure indexer config path does not exist: ${clojureIndexer.configPath}`,
      });
    }
  }
}

function validateDeclaredCouplings(
  config: ProjectConfig,
  diagnostics: ConfigDiagnostic[],
  opts: { projectRoot?: string },
): void {
  if (config.declaredCouplings !== undefined && !Array.isArray(config.declaredCouplings)) {
    diagnostics.push({ level: 'error', path: 'declaredCouplings', message: 'Must be an array.' });
    return;
  }
  for (const [index, coupling] of (config.declaredCouplings ?? []).entries()) {
    validateDeclaredCoupling(coupling, `declaredCouplings[${index}]`, diagnostics, opts);
  }
}

function validateDeclaredCoupling(
  coupling: NonNullable<ProjectConfig['declaredCouplings']>[number],
  path: string,
  diagnostics: ConfigDiagnostic[],
  opts: { projectRoot?: string },
): void {
  if (!coupling.name || coupling.name.trim() === '') {
    diagnostics.push({ level: 'error', path: `${path}.name`, message: 'Declared coupling name is required.' });
  }
  if (!Array.isArray(coupling.files) || coupling.files.length < 2) {
    diagnostics.push({
      level: 'error',
      path: `${path}.files`,
      message: 'Declared coupling needs at least two files.',
    });
  } else {
    validateDeclaredCouplingFiles(coupling.files, path, diagnostics, opts);
  }
  if (coupling.reason !== undefined && coupling.reason.trim() === '') {
    diagnostics.push({
      level: 'error',
      path: `${path}.reason`,
      message: 'Declared coupling reason cannot be blank.',
    });
  }
}

function validateDeclaredCouplingFiles(
  files: readonly string[],
  path: string,
  diagnostics: ConfigDiagnostic[],
  opts: { projectRoot?: string },
): void {
  for (const [fileIndex, file] of files.entries()) {
    if (!file || file.trim() === '') {
      diagnostics.push({
        level: 'error',
        path: `${path}.files[${fileIndex}]`,
        message: 'Declared coupling file path is required.',
      });
    } else if (opts.projectRoot && !existsSync(join(opts.projectRoot, file))) {
      diagnostics.push({
        level: 'warning',
        path: `${path}.files[${fileIndex}]`,
        message: `Declared coupling file does not exist: ${file}`,
      });
    }
  }
}

function validateSuppressions(
  config: ProjectConfig,
  diagnostics: ConfigDiagnostic[],
  opts: { now?: Date; projectRoot?: string },
): void {
  const now = opts.now ?? new Date();
  if (config.suppressions !== undefined && !Array.isArray(config.suppressions)) {
    diagnostics.push({ level: 'error', path: 'suppressions', message: 'Must be an array.' });
  }
  for (const [index, suppression] of (Array.isArray(config.suppressions) ? config.suppressions : []).entries()) {
    const path = `suppressions[${index}]`;
    if (!isRecordObject(suppression)) {
      diagnostics.push({ level: 'error', path, message: 'Suppression must be an object.' });
      continue;
    }
    validateSuppressionIdentity(suppression, path, diagnostics);
    validateSuppressionFile(suppression, path, diagnostics, opts.projectRoot);
    validateSuppressionExpiry(suppression, path, diagnostics, now);
    validateSuppressionDecision(suppression, path, diagnostics, opts.projectRoot);
  }
}

type ConfiguredSuppression = NonNullable<ProjectConfig['suppressions']>[number];

function validateSuppressionIdentity(
  suppression: ConfiguredSuppression,
  path: string,
  diagnostics: ConfigDiagnostic[],
): void {
  if (!suppression.reason || suppression.reason.trim() === '') {
    diagnostics.push({ level: 'error', path: `${path}.reason`, message: 'Suppression reason is required.' });
  }
  if (suppression.id !== undefined && suppression.id.trim() === '') {
    diagnostics.push({ level: 'error', path: `${path}.id`, message: 'Suppression id cannot be blank.' });
  }
  if (suppression.check !== undefined && suppression.check.trim() === '') {
    diagnostics.push({ level: 'error', path: `${path}.check`, message: 'Suppression check cannot be blank.' });
  }
  if (suppression.id) return;
  if (!suppression.check || !suppression.file) {
    diagnostics.push({ level: 'error', path, message: 'Suppression must include id or both check and file.' });
  } else {
    diagnostics.push({
      level: 'warning',
      path,
      message: 'Check+file suppressions waive every matching finding in that file; prefer a stable id when available.',
    });
  }
}

function validateSuppressionFile(
  suppression: ConfiguredSuppression,
  path: string,
  diagnostics: ConfigDiagnostic[],
  projectRoot: string | undefined,
): void {
  if (suppression.file !== undefined) {
    if (suppression.file.trim() === '') {
      diagnostics.push({ level: 'error', path: `${path}.file`, message: 'Suppression file path cannot be blank.' });
    } else if (projectRoot && !existsSync(join(projectRoot, suppression.file))) {
      diagnostics.push({
        level: 'warning',
        path: `${path}.file`,
        message: `Suppression file does not exist: ${suppression.file}`,
      });
    }
  }
}

function validateSuppressionExpiry(
  suppression: ConfiguredSuppression,
  path: string,
  diagnostics: ConfigDiagnostic[],
  now: Date,
): void {
  if (suppression.expiresAt) {
    const expires = Date.parse(suppression.expiresAt);
    if (Number.isNaN(expires)) {
      diagnostics.push({ level: 'error', path: `${path}.expiresAt`, message: 'Must be an ISO date string.' });
    } else if (expires <= now.getTime()) {
      diagnostics.push({ level: 'warning', path: `${path}.expiresAt`, message: 'Suppression has expired.' });
    }
  }
}

function validateSuppressionDecision(
  suppression: ConfiguredSuppression,
  path: string,
  diagnostics: ConfigDiagnostic[],
  projectRoot: string | undefined,
): void {
  if (suppression.decision !== undefined && !isSuppressionDecision(suppression.decision)) {
    diagnostics.push({
      level: 'error',
      path: `${path}.decision`,
      message: 'Must be a valid automated-adjudication decision with reason code, evidence, and invalidation rules.',
    });
  } else if (suppression.decision && projectRoot) {
    for (const [evidenceIndex, evidence] of suppression.decision.evidence.entries()) {
      if (evidence.kind !== 'graph' && !existsSync(join(projectRoot, evidence.referent))) {
        diagnostics.push({
          level: 'error',
          path: `${path}.decision.evidence[${evidenceIndex}].referent`,
          message: `Suppression counterevidence does not exist: ${evidence.referent}`,
        });
      }
    }
  }
}

/**
 * Scaffold a default .scipquery.json in the project root.
 * Does not overwrite an existing config.
 */
export function initProjectConfig(projectRoot: string, languages: string[]): string {
  return initProjectConfigDetailed(projectRoot, languages).configPath;
}

export interface InitProjectConfigResult {
  configPath: string;
  changed: boolean;
}

export function initProjectConfigDetailed(projectRoot: string, languages: string[]): InitProjectConfigResult {
  const configPath = join(projectRoot, CONFIG_FILENAME);
  const collaborationDomainId = randomUUID();
  const config: ProjectConfig = {
    collaborationDomainId,
    languages: languages as ProjectConfig['languages'],
  };
  const mutation = mutateTextFileRevisionAware(configPath, (snapshot) => {
    if (!snapshot.revision.exists) return { kind: 'write', text: serializeCurrentProjectConfig(config) };
    const latest = parseProjectConfigSnapshot(snapshot, config);
    if (latest.config.collaborationDomainId) return { kind: 'unchanged' };
    return {
      kind: 'write',
      text: serializeCurrentProjectConfig({
        ...latest.config,
        collaborationDomainId,
      }),
    };
  });
  return { configPath, changed: mutation.changed };
}

/**
 * Ensure this project has one committed collaboration namespace without
 * replacing a concurrently established identity. The generated UUID is an
 * opaque merge boundary, not a repository path or remote URL.
 */
export function ensureProjectCollaborationDomain(
  projectRoot: string,
  config: ProjectConfig,
  collaborationDomainId = randomUUID(),
): ProjectConfigChange {
  const configPath = join(projectRoot, CONFIG_FILENAME);
  let finalConfig = config;
  const mutation = mutateTextFileRevisionAware(configPath, (snapshot) => {
    const latest = parseProjectConfigSnapshot(snapshot, config);
    if (latest.config.collaborationDomainId) {
      finalConfig = latest.config;
      return { kind: 'unchanged' };
    }
    const next: ProjectConfig = {
      ...latest.config,
      collaborationDomainId,
    };
    finalConfig = next;
    return { kind: 'write', text: serializeCurrentProjectConfig(next) };
  });
  return { configPath, config: finalConfig, changed: mutation.changed };
}

/** The config after a change, which may already have been there. */
export interface ProjectConfigChange {
  configPath: string;
  config: ProjectConfig;
  changed: boolean;
}

export function configureProjectLanguages(
  projectRoot: string,
  config: ProjectConfig,
  languages: readonly SupportedLanguage[],
): ProjectConfigChange {
  const configPath = join(projectRoot, CONFIG_FILENAME);
  const desired = [...languages];
  let finalConfig = config;
  const mutation = mutateTextFileRevisionAware(configPath, (snapshot) => {
    const latest = parseProjectConfigSnapshot(snapshot, config);
    if (conflictingFieldEdit(config.languages, latest.config.languages, desired)) {
      throw new FileContentConflictError(configPath, 'languages');
    }
    const next: ProjectConfig = { ...latest.config, languages: desired };
    finalConfig = next;
    return snapshot.revision.exists && !latest.needsMigration && sameJson(next, latest.config)
      ? { kind: 'unchanged' }
      : { kind: 'write', text: serializeCurrentProjectConfig(next) };
  });
  return { configPath, config: finalConfig, changed: mutation.changed };
}

interface ParsedProjectConfigSnapshot {
  config: CurrentProjectConfig;
  needsMigration: boolean;
}

function parseProjectConfigSnapshot(
  snapshot: RevisionedTextSnapshot,
  fallback: ProjectConfig,
): ParsedProjectConfigSnapshot {
  if (!snapshot.revision.exists) {
    return { config: currentProjectConfig(fallback), needsMigration: true };
  }
  const accepted = requireSupportedProjectConfig(decodeProjectConfig(snapshot.text), snapshot.path, 'update');
  return { config: accepted.config, needsMigration: accepted.needsMigration };
}

function sameJson(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function conflictingFieldEdit(base: unknown, latest: unknown, desired: unknown): boolean {
  return !sameJson(base, latest) && !sameJson(latest, desired);
}

function requireSupportedProjectConfig(
  decoded: DecodedProjectConfig,
  configPath: string,
  operation: 'read' | 'update',
): Extract<DecodedProjectConfig, { kind: 'legacy' | 'supported' }> {
  if (decoded.kind === 'legacy' || decoded.kind === 'supported') return decoded;
  if (decoded.kind === 'malformed') {
    const message =
      operation === 'read'
        ? `invalid ${CONFIG_FILENAME} at ${configPath}: ${decoded.reason}`
        : `Cannot update ${configPath}: the latest project config is ${decoded.reason}.`;
    throw new Error(`${message} The file was left untouched.`);
  }
  const prefix =
    operation === 'read'
      ? `invalid ${CONFIG_FILENAME} at ${configPath}`
      : `Cannot update ${configPath}: the latest project config is invalid`;
  throw new Error(
    `${prefix} (unsupported ${decoded.direction} schemaVersion ${decoded.schemaVersion}; ` +
      `this scip-query reads legacy v${LEGACY_PROJECT_CONFIG_SCHEMA_VERSION} and current ` +
      `v${CURRENT_PROJECT_CONFIG_SCHEMA_VERSION}). Upgrade scip-query before retrying; the file was left untouched.`,
  );
}

function reportUnknownConfigKeys(config: ProjectConfig, diagnostics: ConfigDiagnostic[]): void {
  if (!isRecordObject(config as unknown)) return;
  const typedConfig = config as ProjectConfig;
  reportUnknownObjectKeys(diagnostics, typedConfig, '', ROOT_CONFIG_KEYS, RETIRED_CONFIG_KEYS);
  reportUnknownObjectKeys(diagnostics, typedConfig.entryRoots, 'entryRoots', ENTRY_ROOTS_CONFIG_KEYS);
  reportUnknownObjectKeys(diagnostics, typedConfig.architecture, 'architecture', ARCHITECTURE_CONFIG_KEYS);

  reportUnknownConfigArrayKeys(
    diagnostics,
    typedConfig.architecture?.boundaries,
    'architecture.boundaries',
    ARCHITECTURE_BOUNDARY_CONFIG_KEYS,
  );
  reportUnknownIndexerKeys(typedConfig, diagnostics);
  reportUnknownConfigArrayKeys(
    diagnostics,
    typedConfig.declaredCouplings,
    'declaredCouplings',
    DECLARED_COUPLING_CONFIG_KEYS,
  );
  reportUnknownSuppressionKeys(typedConfig, diagnostics);
}

function reportUnknownConfigArrayKeys(
  diagnostics: ConfigDiagnostic[],
  value: unknown,
  path: string,
  keys: ReadonlySet<string>,
): void {
  if (!Array.isArray(value)) return;
  for (const [index, entry] of value.entries()) reportUnknownObjectKeys(diagnostics, entry, `${path}[${index}]`, keys);
}

function reportUnknownIndexerKeys(typedConfig: ProjectConfig, diagnostics: ConfigDiagnostic[]): void {
  if (isRecordObject(typedConfig.indexer)) {
    reportUnknownObjectKeys(diagnostics, typedConfig.indexer, 'indexer', INDEXER_CONFIG_KEYS);
    for (const [language, override] of Object.entries(typedConfig.indexer)) {
      if (INDEXER_CONFIG_KEYS.has(language as SupportedLanguage)) {
        reportUnknownObjectKeys(
          diagnostics,
          override,
          `indexer.${language}`,
          INDEXER_OVERRIDE_CONFIG_KEYS,
          RETIRED_INDEXER_KEYS,
        );
      }
    }
  }
}

function reportUnknownSuppressionKeys(typedConfig: ProjectConfig, diagnostics: ConfigDiagnostic[]): void {
  if (Array.isArray(typedConfig.suppressions)) {
    for (const [index, suppression] of typedConfig.suppressions.entries()) {
      reportUnknownObjectKeys(diagnostics, suppression, `suppressions[${index}]`, SUPPRESSION_CONFIG_KEYS);
      reportUnknownSuppressionDecision(suppression.decision, `suppressions[${index}].decision`, diagnostics);
    }
  }
}

function reportUnknownSuppressionDecision(decision: unknown, path: string, diagnostics: ConfigDiagnostic[]): void {
  if (isRecordObject(decision)) {
    reportUnknownObjectKeys(diagnostics, decision, path, SUPPRESSION_DECISION_KEYS);
    if (Array.isArray(decision['evidence'])) {
      for (const [evidenceIndex, evidence] of decision['evidence'].entries()) {
        reportUnknownObjectKeys(diagnostics, evidence, `${path}.evidence[${evidenceIndex}]`, SUPPRESSION_EVIDENCE_KEYS);
      }
    }
    reportUnknownObjectKeys(
      diagnostics,
      decision['invalidateOn'],
      `${path}.invalidateOn`,
      SUPPRESSION_INVALIDATION_KEYS,
    );
  }
}

function reportUnknownObjectKeys(
  diagnostics: ConfigDiagnostic[],
  value: unknown,
  path: string,
  allowedKeys: ReadonlySet<string>,
  retiredKeys: ReadonlySet<string> = new Set(),
): void {
  if (!isRecordObject(value)) return;
  for (const key of Object.keys(value)) {
    if (allowedKeys.has(key)) continue;
    diagnostics.push({
      level: 'warning',
      path: path ? `${path}.${key}` : key,
      message: retiredKeys.has(key) ? 'No longer used. It can be removed.' : 'Unknown config key.',
    });
  }
}
