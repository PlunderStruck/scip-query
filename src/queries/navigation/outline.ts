import type { ScipDatabase } from '../../storage/db.js';
import { getSourceText, splitSearchableSourceLines } from '../../source/source-text.js';
import type { IndexedDefinition } from '../../domain/types.js';
import { declaredSignature } from '../../storage/scip-rows.js';
import { getDefinitionsForFile } from '../../symbols/definition-catalog.js';
import { resolveFile } from '../../symbols/target.js';
import { placesOf } from '../../symbols/places.js';
import { isAncestorSymbol, nameInFile } from '../../symbols/symbol-parser.js';

/** Something with a name in a file: a declaration, or a call such as `router.post('/pay', …)` that hands code on. */
export interface OutlineNode {
  /** Null for such a call. */
  symbol: string | null;
  shortName: string;
  startLine: number;
  endLine: number;
  signature: string | null;
  /** Calls such as `@Post('/pay')` above a declaration. */
  decorators: string[];
  children: OutlineNode[];
}

/** Where something stands in its file, and the declaration it belongs to when the index says so. */
interface Outlined extends Range {
  node: OutlineNode;
  symbol: string;
  enclosingSymbol: string | null;
}

type Range = Pick<IndexedDefinition, 'startLine' | 'endLine' | 'startChar' | 'endChar'>;

/** What a file declares and hands on, as a tree. */
export function outline(db: ScipDatabase, filePattern: string): OutlineNode[] {
  const path = resolveFile(db, filePattern);
  const lastLine = Math.max(0, splitSearchableSourceLines(getSourceText(db, path)).length - 1);
  const outlined = [...declared(db, path, lastLine), ...handedOn(db, path)].sort(outerFirst);
  const bySymbol = new Map(outlined.map(({ symbol, node }) => [symbol, node]));

  const roots: OutlineNode[] = [];
  const parents = new Map<OutlineNode, OutlineNode>();
  /** What is around the current place in the file. */
  const around: Outlined[] = [];
  for (const one of outlined) {
    while (around.length > 0 && !contains(around.at(-1)!, one)) around.pop();
    const parent = bySymbol.get(one.enclosingSymbol ?? '') ?? around.at(-1)?.node;
    around.push(one);
    if (parent) parents.set(one.node, parent);
    (parent?.children ?? roots).push(one.node);
  }

  assertOutlineOwnershipAcyclic(
    path,
    outlined.map(({ node }) => node),
    parents,
  );
  // The file itself is no declaration in it.
  return decorated(roots.flatMap((root) => (/(?:\/|__init__:)$/.test(root.symbol ?? '') ? root.children : [root])));
}

const declared = (db: ScipDatabase, path: string, lastLine: number): Outlined[] =>
  getDefinitionsForFile(db, path).map((definition) => {
    const { symbol, startLine, startChar, endLine, endChar, enclosingSymbol = null } = definition;
    const node = {
      symbol,
      shortName: nameInFile(symbol),
      startLine,
      endLine: Math.min(endLine, lastLine),
      signature: declaredSignature(definition.documentation),
      decorators: [],
      children: [],
    };
    return { node, symbol, enclosingSymbol, startLine, startChar, endLine, endChar };
  });

function handedOn(db: ScipDatabase, path: string): Outlined[] {
  const { id } = db.get<{ id: number }>('SELECT id FROM documents WHERE relative_path = ?', path)!;
  return placesOf(db, id, path)
    .inside.filter(({ kind }) => kind !== 'declaration')
    .map(({ id: symbol, name, startLine, startChar, endLine, endChar }) => ({
      node: { symbol: null, shortName: name, startLine, endLine, signature: null, decorators: [], children: [] },
      ...{ symbol, enclosingSymbol: null, startLine, startChar, endLine, endChar },
    }));
}

/** Puts decorators on what they decorate. */
const decorated = (nodes: readonly OutlineNode[]): OutlineNode[] =>
  nodes.flatMap((node) => {
    const children = decorated(node.children);
    if (node.symbol !== null || !node.shortName.startsWith('@')) return { ...node, children };
    const [first, ...others] = children;
    return first ? [{ ...first, decorators: [node.shortName, ...first.decorators] }, ...others] : [];
  });

const outerFirst = (left: Outlined, right: Outlined): number =>
  startOrder(left, right) || endOrder(right, left) || (left.symbol < right.symbol ? -1 : 1);

const startOrder = (left: Range, right: Range): number =>
  left.startLine - right.startLine || (left.startChar ?? 0) - (right.startChar ?? 0);

const endOrder = (left: Range, right: Range): number =>
  left.endLine - right.endLine || (left.endChar ?? 0) - (right.endChar ?? 0);

/** Some indexers give everything in a module the range of the module. Then the names have to tell. */
function contains(outer: Outlined, inner: Outlined): boolean {
  if (startOrder(outer, inner) === 0 && endOrder(outer, inner) === 0)
    return isAncestorSymbol(outer.symbol, inner.symbol);
  return endOrder(outer, inner) >= 0;
}

function assertOutlineOwnershipAcyclic(
  path: string,
  nodes: readonly OutlineNode[],
  parents: ReadonlyMap<OutlineNode, OutlineNode>,
): void {
  const checked = new Set<OutlineNode>();
  for (const node of nodes) {
    const chain = new Set<OutlineNode>();
    let current: OutlineNode | undefined = node;
    while (current && !checked.has(current)) {
      if (chain.has(current))
        throw new Error(`Cyclic compiler ownership in ${path}. Reindex before using this outline.`);
      chain.add(current);
      current = parents.get(current);
    }
    for (const member of chain) checked.add(member);
  }
}
