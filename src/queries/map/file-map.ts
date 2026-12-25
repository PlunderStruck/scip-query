import { changesWithEverything, fileHistory, type FileHistory } from '../../analysis/git-history.js';
import { getSourceText, splitSearchableSourceLines } from '../../source/source-text.js';
import type { ScipDatabase } from '../../storage/db.js';
import { componentUses, type ComponentUse } from '../../symbols/component-uses.js';
import { getDefinitionsForFile } from '../../symbols/definition-catalog.js';
import { dispatchDeclarations } from '../../symbols/dispatch-declarations.js';
import {
  fileDependencies,
  type FileDependencyDirection,
  type FileDependencyRelation,
} from '../../symbols/file-dep-graph.js';
import { referencingFiles } from '../../symbols/symbol-references.js';
import { outline, type OutlineNode } from '../navigation/outline.js';

/** One file: what it declares, who uses that, and what it needs itself. */
export interface FileMap {
  kind: 'file';
  file: string;
  /** Its length. */
  lines: number;
  declarations: Declared[];
  imports: ConnectedFile[];
  importedBy: ConnectedFile[];
  history: FileHistory | null;
}

export interface Declared extends Omit<OutlineNode, 'children'> {
  /** Other files that use it. */
  usedBy: string[];
  /** Other files that use the same member of an interface or class above its own, and so perhaps this one. */
  usedThroughBase: string[];
  children: Declared[];
}

export interface ConnectedFile {
  file: string;
  /**
   * `path`: a string holds the path of the file, as for a worker. `symbol-use`: no import names the file. Its symbols
   * arrive through a re-export or an inferred type. `component`: the text of a component such as `Card.vue` uses it.
   */
  relation: FileDependencyRelation | 'component';
}

export function fileMap(db: ScipDatabase, file: string): FileMap {
  const definitions = getDefinitionsForFile(db, file);
  const above = dispatchDeclarations(db, definitions);
  const users = referencingFiles(db, [...definitions, ...[...above.values()].flat()]);
  const inComponents = componentUses(db, definitions);
  const ids = new Map(definitions.map(({ symbol, symbolId }) => [symbol, symbolId]));
  const withUsers = ({ children, ...node }: OutlineNode): Declared => {
    const id = ids.get(node.symbol ?? '') ?? -1;
    const usedBy = new Set([...(users.get(id) ?? []), ...filesOf(inComponents.get(id))]);
    const through = new Set((above.get(id) ?? []).flatMap(({ symbolId }) => [...(users.get(symbolId) ?? [])]));
    return {
      ...node,
      usedBy: [...usedBy].sort(),
      usedThroughBase: [...through].filter((user) => user !== file && !usedBy.has(user)).sort(),
      children: children.map(withUsers),
    };
  };
  return {
    kind: 'file',
    file,
    lines: splitSearchableSourceLines(getSourceText(db, file)).length,
    declarations: outline(db, file).map(withUsers),
    imports: connected(db, 'forward', file),
    importedBy: [
      ...connected(db, 'reverse', file),
      ...[...new Set([...inComponents.values()].flatMap(filesOf))]
        .sort()
        .map((component) => ({ file: component, relation: 'component' as const })),
    ],
    history: fileHistory(db.config.projectRoot, file, (other) => !changesWithEverything(db, other)),
  };
}

const filesOf = (uses: readonly ComponentUse[] = []): string[] => uses.map(({ file }) => file);

const connected = (db: ScipDatabase, direction: FileDependencyDirection, file: string): ConnectedFile[] =>
  [...fileDependencies(db, direction, [file])]
    .map(([path, relation]) => ({ file: path, relation }))
    .sort((left, right) => left.relation.localeCompare(right.relation) || (left.file < right.file ? -1 : 1));
