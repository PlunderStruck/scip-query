import { execFileSync, spawn } from 'node:child_process';
import { lstatSync, readdirSync, realpathSync } from 'node:fs';
import { basename, join, posix, relative, sep } from 'node:path';
import { isSourcePath } from '../domain/project-input.js';

/** What one command has learned about the project's files, so it asks git once. */
interface ProjectListing {
  files: Map<string, Listed>;
  /** Where folders really are. */
  folders: Map<string, string>;
}

interface Listed {
  files: readonly string[];
  /** Source files that are links. */
  links: readonly string[];
}

const MAX_LISTING_BYTES = 100 * 1024 * 1024;

let active: ProjectListing | null = null;

/** Start remembering listings; the returned function restores what was active before. */
export function enterProjectListingCache(): () => void {
  const previous = active;
  const entered: ProjectListing = { files: new Map(), folders: new Map() };
  active = entered;
  return () => {
    if (active === entered) active = previous;
  };
}

export function withProjectListingCache<T>(run: () => T): T {
  if (active) return run();
  const leave = enterProjectListingCache();
  try {
    return run();
  } finally {
    leave();
  }
}

/** Where a folder really is, looked up once for all files that a command reads there. */
export function physicalFolder(folder: string, lookUp: (folder: string) => string): string {
  const known = active?.folders.get(folder);
  if (known !== undefined) return known;
  const found = lookUp(folder);
  active?.folders.set(folder, found);
  return found;
}

/**
 * The files people write: what git tracks or does not ignore, or what a walk finds without git. In no order. Source
 * that is a link counts where it really is, as for the compiler, and not at all outside of the project.
 */
export const projectFiles = (root: string): readonly string[] => listing(root).files;

/** The other names that source files have through links, each with the file as it is called where it really is. */
export function linkedSources(root: string): ReadonlyMap<string, string> {
  const { links } = listing(root);
  if (links.length === 0) return new Map();
  const home = realpathSync(root);
  return new Map(
    links.flatMap((link) => {
      try {
        const path = relative(home, realpathSync(join(home, link))).replaceAll(sep, '/');
        return [[link, path] as const];
      } catch {
        // It leads to nothing.
        return [];
      }
    }),
  );
}

const listing = (root: string): Listed => active?.files.get(root) ?? remember(root, gitListing(root));

/** The same without holding up other work while git runs. */
export async function listProjectFiles(root: string): Promise<readonly string[]> {
  const output = await new Promise<string | null>((done) => {
    const git = spawn('git', GIT_LISTING, { cwd: root, stdio: ['ignore', 'pipe', 'ignore'] });
    const chunks: Buffer[] = [];
    git.stdout.on('data', (chunk: Buffer) => chunks.push(chunk));
    git.once('error', () => done(null));
    git.once('close', (code) => done(code === 0 ? Buffer.concat(chunks).toString('utf8') : null));
  });
  return remember(root, output).files;
}

/** Tracked files with their modes, and untracked ones the project does not ignore. */
const GIT_LISTING: readonly string[] = ['ls-files', '-z', '--stage', '--others', '--exclude-standard'];
const TRACKED = /^(\d{6}) [\da-f]+ \d\t/;
const LINK_MODE = '120000';

function gitListing(root: string): string | null {
  try {
    return execFileSync('git', GIT_LISTING, {
      cwd: root,
      encoding: 'utf8',
      maxBuffer: MAX_LISTING_BYTES,
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 30_000,
      killSignal: 'SIGKILL',
    });
  } catch {
    return null;
  }
}

function remember(root: string, output: string | null): Listed {
  const links = new Set<string>();
  const all = output === null ? [...walk(root, links)] : withoutOutput(trackedAndNew(root, output, links));
  const listed = { files: all.filter((file) => !links.has(file)), links: all.filter((file) => links.has(file)) };
  active?.files.set(root, listed);
  return listed;
}

function trackedAndNew(root: string, output: string, links: Set<string>): string[] {
  const paths = splitGitPaths(output).map((entry) => {
    const [start, mode] = TRACKED.exec(entry) ?? [''];
    const path = entry.slice(start.length);
    const isLink = (): boolean => mode === LINK_MODE || (!mode && isLinkNow(join(root, path)));
    if (isSourcePath(path) && isLink()) links.add(path);
    return path;
  });
  // A file in a merge conflict is there once for each side.
  return [...new Set(paths)];
}

const isLinkNow = (path: string): boolean => lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() === true;

/** Installed packages, caches and local settings. Never source, wherever they are. */
const TOOL_FOLDERS: ReadonlySet<string> = new Set([
  'node_modules',
  '.git',
  '.hg',
  '.svn',
  '.next',
  '.nuxt',
  '.cache',
  '.turbo',
  '.nbb',
  '.cpcache',
  '.shadow-cljs',
  '.dart_tool',
  '.gradle',
  '.scipquery-cache',
  '.stryker-tmp',
  '__pycache__',
  '.venv',
  'venv',
  '.idea',
  '.vscode',
]);

/**
 * What build tools call their output. They write it next to the manifest of
 * the package they build. Anywhere else these are names like any other.
 */
const OUTPUT_FOLDERS: ReadonlySet<string> = new Set(['dist', 'coverage']);
/** Names that also hold hand-written files, for which git's word is better. */
const MAYBE_OUTPUT_FOLDERS: ReadonlySet<string> = new Set(['build', 'out', 'target']);

const MANIFEST =
  /^(?:package\.json|tsconfig\.json|Cargo\.toml|pyproject\.toml|setup\.py|pom\.xml|build\.gradle(?:\.kts)?|build\.sbt|CMakeLists\.txt|pubspec\.yaml|composer\.json|.+\.(?:cs|vb)proj)$/;

export const splitGitPaths = (output: string): string[] => output.split('\0').filter(Boolean);

/** Leaves out what git lists although no one writes it by hand. `files` are all there are, manifests included. */
export function withoutOutput(files: string[]): string[] {
  const suspect = new RegExp(`(?:^|/)(?:${[...TOOL_FOLDERS, ...OUTPUT_FOLDERS].join('|').replaceAll('.', '\\.')})/`);
  if (!files.some((file) => suspect.test(file))) return files;
  const packages = new Set(['', ...files.filter((file) => MANIFEST.test(basename(file))).map(folderOf)]);
  return files.filter((file) => {
    if (!suspect.test(file)) return true;
    const folders = file.split('/').slice(0, -1);
    return !folders.some(
      (name, depth) =>
        TOOL_FOLDERS.has(name) || (OUTPUT_FOLDERS.has(name) && packages.has(folders.slice(0, depth).join('/'))),
    );
  });
}

const folderOf = (file: string): string => file.slice(0, Math.max(0, file.lastIndexOf('/')));

function* walk(root: string, links: Set<string>, folder = ''): Generator<string> {
  let entries;
  try {
    entries = readdirSync(join(root, folder), { withFileTypes: true });
  } catch {
    return;
  }
  const isPackage = folder === '' || entries.some(({ name }) => MANIFEST.test(name));
  const isOutput = (name: string): boolean =>
    TOOL_FOLDERS.has(name) || (isPackage && (OUTPUT_FOLDERS.has(name) || MAYBE_OUTPUT_FOLDERS.has(name)));
  for (const entry of entries) {
    const path = posix.join(folder, entry.name);
    if (entry.isSymbolicLink() && isSourcePath(path)) links.add(path);
    if (!entry.isDirectory()) yield path;
    else if (!isOutput(entry.name)) yield* walk(root, links, path);
  }
}
