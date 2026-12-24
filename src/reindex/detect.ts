import { existsSync, readdirSync } from 'node:fs';
import { extname, join } from 'node:path';
import { LANGUAGE_SOURCE_EXTENSIONS } from '../domain/project-input.js';
import type { SupportedLanguage } from '../domain/types.js';
import { projectFiles } from '../platform/project-listing.js';

interface LanguageMarker {
  language: SupportedLanguage;
  files?: string[];
  globs?: string[];
}

/** Code of others that is kept with the project, and what .NET builds. */
const FOREIGN = /(?:^|\/)(?:vendor|bin|obj)\//;

/**
 * Marker files that indicate a language is present in a project.
 * Ordered roughly by specificity — more specific markers first.
 */
const LANGUAGE_MARKERS: LanguageMarker[] = [
  {
    language: 'typescript',
    files: ['tsconfig.json', 'tsconfig.base.json'],
  },
  { language: 'rust', files: ['Cargo.toml'] },
  { language: 'go', files: ['go.mod'] },
  { language: 'java', files: ['pom.xml', 'build.gradle', 'build.gradle.kts'] },
  { language: 'kotlin', files: ['build.gradle.kts'] },
  { language: 'scala', files: ['build.sbt'] },
  {
    language: 'clojure',
    files: ['deps.edn', 'project.clj', 'bb.edn', 'shadow-cljs.edn'],
  },
  { language: 'python', files: ['pyproject.toml', 'setup.py', 'setup.cfg', 'Pipfile'] },
  { language: 'ruby', files: ['Gemfile'] },
  {
    language: 'cpp',
    files: ['compile_commands.json', 'CMakeLists.txt', 'Makefile'],
  },
  { language: 'c', files: ['compile_commands.json', 'CMakeLists.txt', 'Makefile'] },
  { language: 'csharp', globs: ['*.csproj', '*.sln'] },
  { language: 'vb', globs: ['*.vbproj'] },
  { language: 'dart', files: ['pubspec.yaml'] },
  { language: 'php', files: ['composer.json'] },
  { language: 'javascript', files: ['package.json'] }, // Last — very common
];

/**
 * Detect which languages are present in a project directory by checking for
 * marker files, root-level project files, and source-file extensions.
 * `paths` are the project's files, for a caller that has listed them already.
 */
export function detectLanguages(
  projectRoot: string,
  paths: Iterable<string> = projectFiles(projectRoot),
): SupportedLanguage[] {
  const detected: SupportedLanguage[] = [];
  const rootEntries = safeReadDir(projectRoot);
  const extensionSet = extensionsOf(paths);

  for (const marker of LANGUAGE_MARKERS) {
    if (hasMarkerFile(projectRoot, marker.files)) {
      detected.push(marker.language);
      continue;
    }

    if (matchesRootGlob(rootEntries, marker.globs)) {
      detected.push(marker.language);
      continue;
    }

    if (LANGUAGE_SOURCE_EXTENSIONS[marker.language].some((extension) => extensionSet.has(extension))) {
      detected.push(marker.language);
    }
  }

  // If we found TypeScript, don't also report JavaScript (it's implied).
  if (detected.includes('typescript')) {
    removeLanguage(detected, 'javascript');
  }

  distinguishCSourceLanguages(detected, extensionSet);

  return detected;
}

function safeReadDir(projectRoot: string): string[] {
  try {
    return readdirSync(projectRoot);
  } catch {
    return [];
  }
}

function hasMarkerFile(projectRoot: string, files: readonly string[] | undefined): boolean {
  if (!files?.length) {
    return false;
  }

  return files.some((file) => existsSync(join(projectRoot, file)));
}

function matchesRootGlob(entries: readonly string[], globs: readonly string[] | undefined): boolean {
  if (!globs?.length) {
    return false;
  }

  return entries.some((entry) => globs.some((glob) => matchesSimpleGlob(entry, glob)));
}

function matchesSimpleGlob(entry: string, pattern: string): boolean {
  if (pattern === '*') {
    return true;
  }
  if (!pattern.includes('*')) {
    return entry === pattern;
  }
  const [prefix, suffix] = pattern.split('*');
  return entry.startsWith(prefix ?? '') && entry.endsWith(suffix ?? '');
}

function extensionsOf(paths: Iterable<string>): Set<string> {
  const found = new Set<string>();
  for (const path of paths) {
    const extension = extname(path).toLowerCase();
    if (extension && !found.has(extension) && !FOREIGN.test(path)) found.add(extension);
  }
  return found;
}

function removeLanguage(detected: SupportedLanguage[], language: SupportedLanguage): void {
  const index = detected.indexOf(language);
  if (index !== -1) {
    detected.splice(index, 1);
  }
}

function distinguishCSourceLanguages(detected: SupportedLanguage[], extensionSet: Set<string>): void {
  // CMake and Make are shared markers. Let source extensions distinguish a
  // C-only project from C++, while retaining both for genuinely mixed trees.
  if (detected.includes('cpp') && detected.includes('c')) {
    const hasCSource = extensionSet.has('.c');
    const hasCppSource = ['.cc', '.cpp', '.cxx'].some((extension) => extensionSet.has(extension));
    if (hasCSource && !hasCppSource) {
      removeLanguage(detected, 'cpp');
    } else if (!hasCSource) {
      removeLanguage(detected, 'c');
    }
  }
}
