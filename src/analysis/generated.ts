/** Which files a tool wrote, or somebody else, so that what they hold says little about this project. */
import { join } from 'node:path';
import { escapeRegExp } from '../domain/text-pattern.js';
import type { ScipDatabase } from '../storage/db.js';
import { createPerDbValue } from '../storage/per-db-cache.js';
import { readSmall } from './small-files.js';

const GENERATED_PATH = new RegExp(
  [
    String.raw`(?:^|/)(?:__generated__|generated|vendor|third_party|third-party|\.yarn)(?:/|$)`,
    String.raw`(?:^|/)\.pnp\.[\w.]+$`,
    String.raw`\.d(?:\.[^./]+)?\.[cm]?ts$`,
    // Migration journals, snapshots and schema dumps, which their tool rewrites.
    String.raw`(?:^|/)(?:migrations?/meta|drizzle/meta|prisma/migrations)/`,
    String.raw`(?:^|/)(?:_journal\.json|migration_lock\.toml)$`,
    String.raw`(?:^|/)(?:migrations?|drizzle)/(?:[^/]+\.sql|(?:schema|relations)\.[cm]?[jt]s)$`,
    String.raw`snapshot\.json$`,
    String.raw`\.(?:snapshot|generated|gen|min)\.[a-z0-9]+$`,
  ].join('|'),
  'i',
);

export const isGenerated = (db: ScipDatabase, file: string): boolean =>
  GENERATED_PATH.test(file) || saysSo.get(db, () => filesSayingSo(db)).has(file) || isDeclared(db, file);

/** Files that say so at their start, or that no human could read. */
const saysSo = createPerDbValue<ReadonlySet<string>>();
const filesSayingSo = (db: ScipDatabase): Set<string> =>
  new Set(db.all<{ file: string }>('SELECT relative_path AS file FROM documents WHERE made').map(({ file }) => file));

const declared = createPerDbValue<Attribute[]>();
/** Whether the project tells GitHub so in `.gitattributes`. The last line about a file counts. */
const isDeclared = (db: ScipDatabase, file: string): boolean =>
  declared
    .get(db, () => attributes(readSmall(join(db.config.projectRoot, '.gitattributes')) ?? ''))
    .findLast(({ files }) => files.test(file))?.isSet === true;

interface Attribute {
  files: RegExp;
  isSet: boolean;
}

function attributes(text: string): Attribute[] {
  return text.split('\n').flatMap((line) => {
    const [pattern = '', ...words] = line.trim().split(/\s+/);
    const about = pattern.startsWith('#') ? undefined : words.map((word) => ATTRIBUTE.exec(word)).findLast(Boolean);
    return about ? [{ files: filesNamed(pattern), isSet: !about[1] && about[2] !== '=false' }] : [];
  });
}
const ATTRIBUTE = /^(-?)linguist-(?:generated|vendored)(=\w+)?$/;

/** What a pattern of git names: without a slash a file in any folder, else a path from the root. */
function filesNamed(pattern: string): RegExp {
  const path = pattern
    .replace(/^\//, '')
    .split(/(\*+\/|\*+|\?)/)
    .map((part, at, parts) => {
      if (/^\*\*+\/$/.test(part)) return '(?:.*/)?';
      if (/^\*+$/.test(part)) return part !== '*' && at === parts.length - 2 ? '.*' : '[^/]*';
      return part === '*/' ? '[^/]*/' : part === '?' ? '[^/]' : escapeRegExp(part);
    });
  return new RegExp(`^${pattern.includes('/') ? '' : '(?:.*/)?'}${path.join('')}$`);
}
