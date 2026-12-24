/**
 * How the index file changes while others read it: `reindex` in
 * src/reindex/index.ts, `publishIndexDatabase` in src/reindex/index-store.ts,
 * and the read transaction of `ScipDatabase`.
 *
 * Every exported function is one step that no other process can see half of.
 * A process can die between any two of them.
 *
 * What is taken from SQLite and the system as given:
 * - a lock ends with the process that holds it;
 * - a transaction shows one version, and becomes visible at once or not at all;
 * - the log of a database is found by the name of the file (`index.db-wal`),
 *   while an open file stays the same file when another one takes its name.
 */
type Updater = 'u1' | 'u2';
type Reader = 'r1' | 'r2';
/** Files that have the name `index.db` at some time, in this order. */
type File = 'first' | 'second' | 'third';

/** What each file says about the project. Higher is newer. */
const content: Record<File, number> = { first: 0, second: 0, third: 0 };
/** `log` keeps changes in a file beside it until they are merged. `plain` has everything in one file. */
const journal: Record<File, 'log' | 'plain'> = { first: 'log', second: 'log', third: 'log' };
let named: File = 'first';
let newest = 0;

let lockedBy: Updater | 'nobody' = 'nobody';
/** The connection that shuts out everyone else from a file, while its owner replaces it. */
let aloneOn: File | 'none' = 'none';

type UpdaterStep = 'idle' | 'building' | 'built' | 'alone' | 'merged' | 'replaced' | 'shared' | 'editing' | 'done';
const updater: Record<Updater, UpdaterStep> = { u1: 'idle', u2: 'idle' };
let crashes = 0;

type ReaderStep = 'closed' | 'opened' | 'reading' | 'done';
const reader: Record<Reader, ReaderStep> = { r1: 'closed', r2: 'closed' };
const opened: Record<Reader, File> = { r1: 'first', r2: 'first' };
const sees: Record<Reader, number> = { r1: 0, r2: 0 };
/** Somebody read a log that belongs to another file, or lost the one they were reading. */
let torn = false;

const nextFile = (file: File): File => (file === 'first' ? 'second' : 'third');
const isRead = (file: File): boolean =>
  (reader.r1 === 'reading' && opened.r1 === file) || (reader.r2 === 'reading' && opened.r2 === file);

/** @fair */
export const lock = (self: Updater) => {
  if (updater[self] !== 'idle' || lockedBy !== 'nobody') return;
  lockedBy = self;
  updater[self] = 'building';
};

/** @fair */
export const buildWhole = (self: Updater) => {
  if (updater[self] !== 'building' || named === 'third') return;
  content[nextFile(named)] = newest + 1;
  journal[nextFile(named)] = 'log';
  updater[self] = 'built';
};

/** `IndexEditor` on the published file. It turns a file that a crash left plain back into one with a log. @fair */
export const buildPart = (self: Updater) => {
  if (updater[self] !== 'building') return;
  if (journal[named] === 'plain' && !isRead(named)) journal[named] = 'log';
  updater[self] = 'editing';
};

/** @fair */
export const commitPart = (self: Updater) => {
  // Without a log a commit waits until nobody reads.
  if (updater[self] !== 'editing' || (journal[named] === 'plain' && isRead(named))) return;
  newest += 1;
  content[named] = newest;
  updater[self] = 'done';
};

/** @fair */
export const openAlone = (self: Updater) => {
  if (updater[self] !== 'built') return;
  if (isRead(named)) updater[self] = 'shared';
  else {
    aloneOn = named;
    updater[self] = 'alone';
  }
};

/** @fair */
export const mergeLog = (self: Updater) => {
  if (updater[self] !== 'alone') return;
  if (isRead(named)) torn = true;
  journal[named] = 'plain';
  updater[self] = 'merged';
};

/** @fair */
export const rename = (self: Updater) => {
  if (updater[self] !== 'merged') return;
  named = nextFile(named);
  newest = content[named];
  updater[self] = 'replaced';
};

/** @fair */
export const letIn = (self: Updater) => {
  if (updater[self] !== 'replaced') return;
  aloneOn = 'none';
  updater[self] = 'done';
};

/** Somebody reads the old file, so its content is replaced in one transaction. @fair */
export const copyOver = (self: Updater) => {
  if (updater[self] !== 'shared' || (journal[named] === 'plain' && isRead(named))) return;
  newest += 1;
  content[named] = newest;
  updater[self] = 'done';
};

/** @fair */
export const unlock = (self: Updater) => {
  if (updater[self] !== 'done' || lockedBy !== self) return;
  lockedBy = 'nobody';
};

export const crash = (self: Updater) => {
  if (updater[self] === 'idle' || crashes === 1) return;
  crashes += 1;
  updater[self] = 'idle';
  if (lockedBy === self) {
    lockedBy = 'nobody';
    aloneOn = 'none';
  }
};

/** Opening a file takes no lock yet. @fair */
export const open = (self: Reader) => {
  if (reader[self] !== 'closed') return;
  opened[self] = named;
  reader[self] = 'opened';
};

/** @fair */
export const begin = (self: Reader) => {
  if (reader[self] !== 'opened' || aloneOn === opened[self]) return;
  if (journal[opened[self]] === 'log' && opened[self] !== named) torn = true;
  sees[self] = content[opened[self]];
  reader[self] = 'reading';
};

/** @fair */
export const close = (self: Reader) => {
  if (reader[self] !== 'reading') return;
  reader[self] = 'done';
};

/** One process changes the index at a time. */
export const oneUpdater = () =>
  !(['u1', 'u2'] as const).every((self) => updater[self] !== 'idle' && updater[self] !== 'done');

/** A log belongs to the file whose name it carries, so a file that lost its name must not have one. */
export const neverTorn = () => !torn;

/** Whoever finds the index finds its newest state. */
export const nameLeadsToNewest = () => content[named] === newest;

/** A reader keeps the version it began with, and never one that nobody published. */
export const readsPublished = () =>
  (['r1', 'r2'] as const).every((self) => reader[self] !== 'reading' || sees[self] <= newest);

/** @always */
export const neverOlder = (before: { newest: number }) => newest >= before.newest;

/** @eventually */
export const everyoneFinishes = () =>
  reader.r1 === 'done' && reader.r2 === 'done' && updater.u1 === 'done' && updater.u2 === 'done';
