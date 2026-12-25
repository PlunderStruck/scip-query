/** Finds files that may be loaded by whoever gets the path of their folder, or a pattern that they fit. */
import { posix } from 'node:path';
import { groupBy } from '../domain/group-by.js';
import { withoutBraces } from '../domain/path-glob.js';
import type { NamedFolder } from '../storage/file-imports.js';
import type { Mention } from './file-mentions.js';
import { isNumberedStep } from './frameworks.js';

const ENDING = /(?:\.d)?\.[cm]?[jt]sx?$/;
/** Endings of the files that one with this ending can be made from. */
const MADE_FROM: Readonly<Record<string, readonly string[]>> = {
  '.js': ['.ts', '.tsx', '.jsx'],
  '.jsx': ['.tsx'],
  '.mjs': ['.mts'],
  '.cjs': ['.cts'],
};
/** What tells files of one kind, in the last step of a pattern. */
const NAME = /(?!index)[a-z]{2}/i;
/** Folders that compiled files go to, in place of `src` or of nothing. */
const OUTPUT = /^(?:dist|build|out|output|lib)$/;
/** Settings of tools that read code and run none of it. They name folders to check them or to leave them alone. */
const READS_ONLY =
  /(?:^|\/)(?:\.[\w.-]*ignore|\.gitattributes|(?:CODE)?OWNERS|[jt]sconfig[\w.-]*\.json|\.?(?:eslint|oxlint|prettier|stylelint|biome|knip|jest|vitest|codecov|sonar|renovate|labeler|lint-?staged|commitlint|nyc|c8|dependency-cruiser|cspell|tailwind)[\w.-]*)$/i;
/** Whether what a file says of others runs none of them. */
export const readsOnly = (file: string): boolean => READS_ONLY.test(file);

/** Files that something loads by the name of their folder. */
export interface FolderLoad {
  place: Mention;
  files: string[];
  /** Whether some function gets the folder and can take anything of what is in there. */
  takesAll: boolean;
}

/**
 * Where something may load files by the name of their folder. A function that gets one folder may. Any other place does
 * when it is the only reason there can be for most files in there. Else it only lists them, or puts new ones there.
 */
export function folderLoads(folders: CodeFolders, named: Iterable<NamedFolder>): FolderLoad[] {
  return [...named].flatMap(({ file, line, path, isHanded }) => {
    if (readsOnly(file) || path.startsWith('!')) return [];
    return withoutBraces(path).flatMap((one) => {
      const files = filesFor(new PathPattern(one), folders, file, isHanded);
      return files.length === 0
        ? []
        : [{ place: { file, line }, files, takesAll: isHanded && folders.isMostlyWaiting(files) }];
    });
  });
}

/** The files that something may load by a pattern, written in one of the files. */
function filesFor(pattern: PathPattern, folders: CodeFolders, from: string, isHanded: boolean): string[] {
  const isClear = isHanded && pattern.isExact;
  if (!isClear && !folders.mayHold(pattern)) return [];
  const inFolders = folders.filesIn(folders.meantBy(pattern, from)).filter(pattern.hasEnding);
  const byName = folders.filesFitting(pattern);
  return [
    ...(isClear || folders.isMostlyWaiting(inFolders) ? inFolders : []),
    ...(pattern.isKind || folders.isMostlyWaiting(byName) ? byName : []),
  ];
}

/** A path with `*` for what the code does not say. It starts at the root of the project, or nobody knows where. */
class PathPattern {
  /** Whether it says where it starts. */
  readonly isRooted: boolean;
  /** `jobs/**` is all that is somewhere in `jobs`. */
  readonly #isDeep: boolean;
  /** Whether nothing says that the last step is a file. */
  readonly #isWhole: boolean;
  readonly #ending: string | undefined;
  readonly #steps: readonly string[];
  /** Steps in front of the last one. */
  readonly #around: readonly string[];
  /** Folders that are written out. */
  readonly #written: readonly string[];
  readonly #folder: RegExp | null;
  readonly #file: RegExp | null;

  constructor(readonly text: string) {
    this.isRooted = text.startsWith('./');
    const plain = text.replace(this.isRooted ? /^(?:\.?\/)+/ : /^(?:\.?\/|\*\/)+/, '').replace(/\/+$/, '');
    const bare = plain.replace(/\.\*$/, '').replace(ENDING, '');
    const path = bare.replace(/(?:\/\*\*)+(?:\/\*)?$/, '');
    this.#ending = ENDING.exec(plain)?.[0];
    this.#isDeep = path !== bare;
    this.#isWhole = this.#isDeep || bare === plain;
    this.#steps = path === '' ? [] : path.split('/');
    this.#around = this.#steps.slice(0, -1);
    this.#written = (this.#isWild || !this.#isWhole ? this.#around : this.#steps).filter((step) => !step.includes('*'));
    this.#file = this.#namesFiles ? this.#compile(this.#steps) : null;
    this.#folder = this.#namesFiles || this.#isVague ? null : this.#folderPattern();
  }

  get #last(): string {
    return this.#steps.at(-1) ?? '';
  }

  /** What is written after the last `*`. */
  get #tail(): string {
    return this.#last.slice(this.#last.lastIndexOf('*') + 1);
  }

  get #isWild(): boolean {
    return this.#last.includes('*');
  }

  /** Whether it is one folder. */
  get isExact(): boolean {
    const isWritten = this.#written.length === this.#steps.length;
    return isWritten && this.#isWhole && !this.#isDeep && (this.isRooted || this.#written.length > 1);
  }

  /** Whether it is for files with a common part in their names. That is so in `*.job`, while `job*` may be any. */
  get isKind(): boolean {
    return this.#isWild && NAME.test(this.#last) && (this.#written.length > 0 || this.#last.startsWith('*'));
  }

  get #namesFiles(): boolean {
    return this.isKind || (!this.#isWild && !this.#isWhole && this.#written.length > 0);
  }

  /** With several open steps at its end, nothing says what is meant unless it is known where it starts. */
  get #isVague(): boolean {
    const isOpen = !this.isRooted && this.#isWild && (this.#around.at(-1) ?? '*').includes('*');
    return this.#written.length === 0 || isOpen;
  }

  /** The last folder that is written out. */
  get lastStep(): string | undefined {
    return this.#written.findLast((step) => !OUTPUT.test(step));
  }

  hasEnding = (file: string): boolean =>
    this.#ending === undefined || [this.#ending, ...(MADE_FROM[this.#ending] ?? [])].some((one) => file.endsWith(one));

  isFolder(path: string): boolean {
    return this.#folder?.test(path) ?? false;
  }

  /** The first folder on the way to one of them that the pattern stands for. */
  top(folder: string): string {
    const steps = folder.split('/');
    return steps.map((_, at) => steps.slice(0, at + 1).join('/')).find((path) => this.isFolder(path)) ?? folder;
  }

  /** Whether the pattern asks for a file with this path, which goes without the ending. */
  isStem(path: string): boolean {
    // The end alone rules most of them out.
    return this.#file !== null && path.endsWith(this.#tail) && this.#file.test(path);
  }

  /** `jobs/*` can be all files in `jobs` and all folders in it. */
  #folderPattern(): RegExp {
    const folders = [...(this.#isWild ? [this.#around] : []), ...(this.#isWhole ? [this.#steps] : [])];
    return new RegExp(folders.map((steps) => this.#compile(steps, this.#isDeep ? '(?:/.*)?$' : '$').source).join('|'));
  }

  #compile(steps: readonly string[], end = '$'): RegExp {
    const start = this.isRooted ? '^' : '(?:^|/)';
    const body = steps.map((step, at) => stepPattern(step, at === steps.length - 1)).join('');
    return new RegExp(`${start}${body}${end}`);
  }
}

function stepPattern(step: string, isLast: boolean): string {
  const end = isLast ? '' : '/';
  if (step === '**') return isLast ? '.*' : '(?:.*/)?';
  if (OUTPUT.test(step) && !isLast) return `(?:(?:${step}|src)/)?`;
  const escaped = step.replace(/\*+|[.+^$()|[\]{}\\?]/g, (part) => (part.startsWith('*') ? '[^/]*' : `\\${part}`));
  return `${escaped}${end}`;
}

/** The folders of a project that hold code. */
export class CodeFolders {
  readonly #files: ReadonlyMap<string, readonly string[]>;
  readonly #waiting: ReadonlySet<string>;
  /** Folders with files that wait for a reason. */
  readonly #hopeful: ReadonlySet<string>;
  /** Steps in their paths. */
  readonly #words: ReadonlySet<string>;
  /** Folders by each path that somebody may mean them by, with how many steps they are below. */
  readonly #named = new Map<string, { folder: string; below: number }[]>();
  /** Those paths by the steps in them. */
  readonly #byStep = new Map<string, string[]>();
  readonly #fitting = new Map<string, readonly string[]>();
  /** Files by their paths without an ending. */
  readonly #stems: readonly { stem: string; files: readonly string[] }[];

  /** `waiting` are files without a reason to be there, and `isImported` says whether something in use imports one. */
  constructor(
    readonly files: readonly string[],
    waiting: readonly string[],
    private readonly isImported: (file: string) => boolean,
  ) {
    this.#files = groupBy(files, parentOf);
    const byStem = groupBy(files, (file) => file.replace(ENDING, ''));
    this.#stems = [...byStem].map(([stem, alike]) => ({ stem, files: alike }));
    this.#waiting = new Set([...waiting, ...files.filter((file) => isNumberedStep(file) && !isImported(file))]);
    this.#hopeful = new Set([...this.#waiting].map(parentOf));
    this.#words = new Set([...this.#hopeful].flatMap((folder) => folder.split('/')));
    for (const folder of this.#files.keys())
      for (const [below, name] of this.#namesOf(folder).entries()) add(this.#named, name, { folder, below });
    for (const name of this.#named.keys()) for (const step of new Set(name.split('/'))) add(this.#byStep, step, name);
  }

  /** By any of these somebody may mean a folder with files that wait for a reason. */
  get names(): string[] {
    return [...new Set([...this.#hopeful].flatMap((folder) => this.#namesOf(folder)))];
  }

  mayHold({ lastStep }: PathPattern): boolean {
    return lastStep === undefined || this.#words.has(lastStep);
  }

  /** The folders that a pattern stands for in the words of a file. */
  meantBy(pattern: PathPattern, from: string): string[] {
    const { lastStep, isRooted } = pattern;
    const names = lastStep === undefined ? [...this.#named.keys()] : (this.#byStep.get(lastStep) ?? []);
    const meant = names
      .filter((name) => pattern.isFolder(name))
      .map((name) => ({ name, distance: isRooted ? 0 : distance(from, pattern.top(name)) }));
    // Several packages can have a folder of that name. The closest is meant.
    const least = Math.min(...meant.map((one) => one.distance));
    const found = meant.flatMap((one) => (one.distance === least ? this.#named.get(one.name)! : []));
    const furthest = isRooted ? 2 : 1;
    return [...new Set(found.flatMap(({ folder, below }) => (below <= furthest ? [folder] : [])))];
  }

  /** Files with a name such as a pattern asks for. */
  filesFitting(pattern: PathPattern): readonly string[] {
    // Settings of a kind stand in many packages.
    const known =
      this.#fitting.get(pattern.text) ??
      this.#stems.flatMap(({ stem, files }) => (pattern.isStem(stem) ? files.filter(pattern.hasEnding) : []));
    this.#fitting.set(pattern.text, known);
    return known;
  }

  filesIn(folders: readonly string[]): string[] {
    return folders.flatMap((folder) => this.#files.get(folder)!);
  }

  isMostlyWaiting(files: readonly string[]): boolean {
    const count = (is: (file: string) => boolean): number => files.reduce((sum, file) => sum + (is(file) ? 1 : 0), 0);
    return count((file) => this.#waiting.has(file)) > count(this.isImported);
  }

  /** The folder and those close around it that hold nothing but folders: whoever looks there finds it. */
  #namesOf(folder: string): string[] {
    const names = [folder];
    for (let at = parentOf(folder); names.length < 3 && at !== '' && !this.#files.has(at); at = parentOf(at))
      names.push(at);
    return names;
  }
}

function add<T>(map: Map<string, T[]>, key: string, value: T): void {
  const known = map.get(key);
  if (known) known.push(value);
  else map.set(key, [value]);
}

const parentOf = (path: string): string => (path.includes('/') ? posix.dirname(path) : '');

/** How many steps it takes to a folder from that of a file. */
function distance(file: string, folder: string): number {
  const here = parentOf(file).split('/');
  const there = folder.split('/');
  const parting = there.findIndex((step, at) => step !== here[at]);
  const common = parting === -1 ? there.length : parting;
  return here.length + there.length - 2 * common;
}
