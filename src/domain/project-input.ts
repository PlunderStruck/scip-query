import { escapeRegExp } from './text-pattern.js';
import type { SupportedLanguage } from './types.js';

/**
 * Files whose presence identifies a language to its indexer. Indexer
 * descriptors reuse this table so language detection and cache invalidation
 * cannot silently assign different meanings to the same marker.
 */
export const LANGUAGE_INDEX_MARKERS = {
  typescript: ['tsconfig.json'],
  javascript: ['package.json'],
  java: ['pom.xml', 'build.gradle'],
  scala: ['build.sbt'],
  kotlin: ['build.gradle.kts'],
  rust: ['Cargo.toml'],
  python: ['pyproject.toml', 'setup.py'],
  ruby: ['Gemfile'],
  go: ['go.mod'],
  cpp: ['CMakeLists.txt', 'Makefile'],
  c: ['CMakeLists.txt', 'Makefile'],
  csharp: ['*.csproj', '*.sln'],
  vb: ['*.vbproj', '*.sln'],
  dart: ['pubspec.yaml'],
  php: ['composer.json'],
  clojure: ['deps.edn', 'project.clj', 'bb.edn', 'shadow-cljs.edn'],
} satisfies Record<SupportedLanguage, readonly string[]>;

const LANGUAGE_ADDITIONAL_INDEX_INPUTS = {
  typescript: ['package.json', 'tsconfig.*.json', 'jsconfig.json', 'jsconfig.*.json'],
  javascript: ['tsconfig.json', 'tsconfig.*.json', 'jsconfig.json', 'jsconfig.*.json'],
  java: [
    'build.gradle.kts',
    'settings.gradle',
    'settings.gradle.kts',
    'gradle.properties',
    'gradle.lockfile',
    'gradle-wrapper.properties',
  ],
  scala: ['plugins.sbt', 'build.properties'],
  kotlin: [
    'pom.xml',
    'build.gradle',
    'settings.gradle',
    'settings.gradle.kts',
    'gradle.properties',
    'gradle.lockfile',
    'gradle-wrapper.properties',
  ],
  rust: ['Cargo.lock', 'rust-project.json', 'rust-toolchain', 'rust-toolchain.toml'],
  python: ['setup.cfg', 'requirements*.txt', 'Pipfile', 'Pipfile.lock', 'poetry.lock', 'uv.lock'],
  ruby: ['Gemfile.lock', 'gems.locked'],
  go: ['go.sum', 'go.work', 'go.work.sum'],
  cpp: ['compile_commands.json'],
  c: ['compile_commands.json'],
  csharp: [
    'Directory.Build.props',
    'Directory.Build.targets',
    'Directory.Packages.props',
    'packages.lock.json',
    'NuGet.Config',
    'global.json',
  ],
  vb: [
    'Directory.Build.props',
    'Directory.Build.targets',
    'Directory.Packages.props',
    'packages.lock.json',
    'NuGet.Config',
    'global.json',
  ],
  dart: ['pubspec.lock', 'analysis_options.yaml'],
  php: ['composer.lock'],
  clojure: [],
} satisfies Record<SupportedLanguage, readonly string[]>;

/** Files that hold code beside markup. The index has nothing of what is in them. */
const COMPONENTS = ['.vue', '.svelte', '.astro'];
export const isComponent = (path: string): boolean => COMPONENTS.some((ending) => path.toLowerCase().endsWith(ending));

export const LANGUAGE_SOURCE_EXTENSIONS: Record<SupportedLanguage, readonly string[]> = {
  typescript: ['.ts', '.tsx', '.mts', '.cts'],
  javascript: ['.js', '.jsx', '.mjs', '.cjs', ...COMPONENTS],
  java: ['.java'],
  scala: ['.scala'],
  kotlin: ['.kt', '.kts'],
  rust: ['.rs'],
  python: ['.py', '.pyi'],
  ruby: ['.rb'],
  go: ['.go'],
  cpp: ['.cc', '.cpp', '.cxx', '.hpp', '.hh', '.hxx'],
  c: ['.c', '.h'],
  csharp: ['.cs'],
  vb: ['.vb'],
  dart: ['.dart'],
  php: ['.php'],
  clojure: ['.clj', '.cljs', '.cljc'],
};

const SOURCE_EXTENSIONS: ReadonlySet<string> = new Set(Object.values(LANGUAGE_SOURCE_EXTENSIONS).flat());

/** Whether a file holds code of a language that can be indexed, by its name. */
export const isSourcePath = (path: string): boolean =>
  SOURCE_EXTENSIONS.has(path.slice(path.lastIndexOf('.')).toLowerCase());

/** Whether a path, by its name alone, can matter to the index of any of these languages. */
export function indexInputMatcher(languages: readonly SupportedLanguage[]): (path: string) => boolean {
  const extensions = new Set<string>();
  const names = new Set<string>();
  const patterns: RegExp[] = [];
  const family = languages.flatMap((language): SupportedLanguage[] =>
    language === 'typescript' || language === 'javascript' ? ['typescript', 'javascript'] : [language],
  );
  for (const language of family) {
    for (const extension of LANGUAGE_SOURCE_EXTENSIONS[language]) extensions.add(extension);
    for (const marker of [...LANGUAGE_INDEX_MARKERS[language], ...LANGUAGE_ADDITIONAL_INDEX_INPUTS[language]])
      if (marker.includes('*')) patterns.push(new RegExp(`^${marker.split('*').map(escapeRegExp).join('.*')}$`));
      else names.add(marker);
  }
  return (path) => {
    const name = path.slice(path.lastIndexOf('/') + 1);
    const dot = name.lastIndexOf('.');
    return (
      (dot >= 0 && extensions.has(name.slice(dot).toLowerCase())) ||
      names.has(name) ||
      patterns.some((pattern) => pattern.test(name))
    );
  };
}
