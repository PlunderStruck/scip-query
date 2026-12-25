/** Who runs files, or gets what they hold, without naming any of that. */
import { groupBy } from '../domain/group-by.js';
import type { ScipDatabase } from '../storage/db.js';
import { loadsOf, type FileLoad } from '../storage/file-imports.js';
import { defaultsAmong, givenBy, unnamedExports, wholeUses, withThosePassingOn } from './file-loads.js';
import { callerAt } from './class-fields.js';
import type { KnownPlace } from './known-places.js';
import { isMadeWithFile, runIn } from './place-contents.js';
import type { Site, Use } from './place-users.js';
import { isWithin, placesOf, type Place } from './places.js';
import type { Step } from './steps.js';

interface FileUse {
  site: Site;
  relationship: Step['relationship'];
  user: KnownPlace;
  /** It gets so much else with the target that what leads there says little about that. */
  shared: boolean;
}

/** More than this in one file is the public side of a package, and whoever gets it all does so for the sake of others. */
const MUCH = 20;

export class FileUsers {
  readonly #defaults: ReadonlySet<number>;
  /** By the id of what they load. */
  readonly #loads: ReadonlyMap<number, readonly FileLoad[]>;

  constructor(
    private readonly db: ScipDatabase,
    targets: readonly (readonly [target: Place, uses: readonly Use[]])[],
  ) {
    this.#defaults = defaultsAmong(
      db,
      targets.flatMap(([{ symbol }]) => symbol?.symbolId ?? []),
    );
    const files = new Set(targets.flatMap(([target, uses]) => this.#filesGiving(target, uses)));
    this.#loads = groupBy(files.size > 0 ? loadsOf(db, [...files]) : [], ({ targetId }) => targetId);
  }

  of(target: Place, uses: readonly Use[]): FileUse[] {
    const isRun = this.#isRunWithFile(target);
    const loaded = this.#filesGiving(target, uses)
      .flatMap((file) => this.#loads.get(file) ?? [])
      .flatMap((load) => {
        const [use] = this.#usedAt(load, load.isCertain ? 'load' : 'path', target);
        if (!use || isRun) return use ?? [];
        const around = runIn(this.db, use.user.place, { whole: true }).direct;
        return givenBy(this.db, load, around)?.id === target.id ? use : [];
      });
    return [...loaded, ...this.#getting(target, uses)];
  }

  /** Whether it runs when its file loads, as the file itself does and what stands in it under a text. */
  #isRunWithFile = (target: Place): boolean => target.kind !== 'declaration' || isMadeWithFile(this.db, target);

  /** The file whose loading runs a target, or those that export it by default. */
  #filesGiving(target: Place, uses: readonly Use[]): number[] {
    const { symbol, documentId } = target;
    if (!symbol || !this.#defaults.has(symbol.symbolId)) return this.#isRunWithFile(target) ? [documentId] : [];
    return exporting(target, uses);
  }

  /** What gets all that a file holds, and with it what nobody names. */
  #getting(target: Place, uses: readonly Use[]): FileUse[] {
    const { kind, id, documentId, around } = target;
    const isExported = (file: number): boolean =>
      kind === 'declaration' && unnamedExports(this.db, file).some((one) => one.id === id);
    const files =
      kind === 'declaration' && around?.kind === 'file'
        ? withThosePassingOn(this.db, exporting(target, uses))
        : [documentId];
    return files
      .filter((file) => wholeUses(this.db, file).length > 0)
      .filter((file) => (file === documentId && this.#isRunWithFile(target)) || isExported(file))
      .flatMap((file) => {
        const shared = isExported(file) && unnamedExports(this.db, file).length > MUCH;
        return wholeUses(this.db, file).flatMap((use) => this.#usedAt(use, use.relationship, target, shared));
      });
  }

  #usedAt(site: Site, relationship: FileUse['relationship'], target: Place, shared = false): FileUse[] {
    const at = placesOf(this.db, site.documentId, site.file).at(site);
    return isWithin(at, target) ? [] : [{ site, relationship, user: callerAt(this.db, at, site), shared }];
  }
}

/** The file of a declaration, and those that export it by name. */
const exporting = ({ documentId }: Place, uses: readonly Use[]): number[] => [
  ...new Set([documentId, ...uses.flatMap((use) => (use.form === 'export' ? use.documentId : []))]),
];
