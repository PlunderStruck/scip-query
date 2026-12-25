import { execFileSync, spawn } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { basename, join } from 'node:path';

/** What one command has learned about the project's files, so it asks git once. */
interface ProjectListing {
  files: Map<string, readonly string[]>;
  /** Where folders really are. */
  folders: Map<string, string>;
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

/** The files people write: what git tracks or does not ignore, or what a walk finds without git. In no order. */
export function projectFiles(root: string): readonly string[] {
  return active?.files.get(root) ?? remember(root, gitListing(root));
}

/** The same without holding up other work while git runs. */
export async function listProjectFiles(root: string): Promise<readonly string[]> {
  const output = await new Promise<string | null>((done) => {
    const git = spawn('git', GIT_LISTING, { cwd: root, stdio: ['ignore', 'pipe', 'ignore'] });
    const chunks: Buffer[] = [];
    git.stdout.on('data', (chunk: Buffer) => chunks.push(chunk));
    git.once('error', () => done(null));
    git.once('close', (code) => done(code === 0 ? Buffer.concat(chunks).toString('utf8') : null));
  });
  return remember(root, output);
}

/** Tracked files and untracked ones the project does not ignore. */
const GIT_LISTING: readonly string[] = ['ls-files', '-z', '--cached', '--others', '--exclude-standard'];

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

function remember(root: string, listing: string | null): readonly string[] {
  const files = listing === null ? [...walk(root)] : withoutOutput(splitGitPaths(listing));
  active?.files.set(root, files);
  return files;
}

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

function* walk(root: string, folder = ''): Generator<string> {
  let entries;
  try {
    entries = readdirSync(join(root, folder), { withFileTypes: true });
  } catch {
    return;
  }
  const isPackage = folder === '' || entries.some(({ name }) => MANIFEST.test(name));
  for (const entry of entries) {
    const { name } = entry;
    const path = folder ? `${folder}/${name}` : name;
    if (!entry.isDirectory()) yield path;
    else if (!TOOL_FOLDERS.has(name) && !(isPackage && (OUTPUT_FOLDERS.has(name) || MAYBE_OUTPUT_FOLDERS.has(name))))
      yield* walk(root, path);
  }
}
