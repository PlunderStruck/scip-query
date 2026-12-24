import type { ScipDatabase } from '../../storage/db.js';
import { readRepositoryTextFile } from '../../source/primitives/repository-text.js';
import { getSourceText, splitSearchableSourceLines } from '../../source/primitives/source-text.js';
import type { IndexedDefinition } from '../../domain/types.js';
import { declaredSignature } from '../../storage/scip-rows.js';
import { getDefinitionsForFile } from '../../symbols/definition-catalog.js';
import { resolveFile } from '../internal/file-resolution.js';
import { isAncestorSymbol, nameInFile } from '../../symbols/symbol-parser.js';

export interface OutlineNode {
  symbol: string;
  shortName: string;
  startLine: number;
  endLine: number;
  signature: string | null;
  children: OutlineNode[];
}

/** What a file declares, as a tree. */
export function outline(db: ScipDatabase, filePattern: string): OutlineNode[] {
  const path = resolveFile(db, filePattern);
  const file = readRepositoryTextFile(db, path);
  if (file?.freshness.semantic.state === 'stale') {
    throw new Error(`Compiler ownership is stale for ${path}. Reindex or read the current file with code.`);
  }
  const definitions = [...getDefinitionsForFile(db, path)].sort(outerFirst);
  const lastLine = Math.max(0, splitSearchableSourceLines(getSourceText(db, path)).length - 1);
  const nodes = definitions.map(
    (definition): OutlineNode => ({
      symbol: definition.symbol,
      shortName: nameInFile(definition.symbol),
      startLine: definition.startLine,
      endLine: Math.min(definition.endLine, lastLine),
      signature: declaredSignature(definition.documentation),
      children: [],
    }),
  );
  const bySymbol = new Map(nodes.map((node) => [node.symbol, node]));

  const roots: OutlineNode[] = [];
  const parents = new Map<OutlineNode, OutlineNode>();
  /** The declarations around the current place in the file, by position in `nodes`. */
  const around: number[] = [];
  definitions.forEach((definition, at) => {
    const node = nodes[at]!;
    while (around.length > 0 && !contains(definitions[around.at(-1)!]!, definition)) around.pop();
    const parent = bySymbol.get(definition.enclosingSymbol ?? '') ?? nodes[around.at(-1) ?? -1];
    around.push(at);
    if (parent) parents.set(node, parent);
    (parent?.children ?? roots).push(node);
  });

  assertOutlineOwnershipAcyclic(path, nodes, parents);
  return roots;
}

const outerFirst = (left: IndexedDefinition, right: IndexedDefinition): number =>
  startOrder(left, right) || endOrder(right, left) || (left.symbol < right.symbol ? -1 : 1);

const startOrder = (left: IndexedDefinition, right: IndexedDefinition): number =>
  left.startLine - right.startLine || (left.startChar ?? 0) - (right.startChar ?? 0);

const endOrder = (left: IndexedDefinition, right: IndexedDefinition): number =>
  left.endLine - right.endLine || (left.endChar ?? 0) - (right.endChar ?? 0);

/** Some indexers give everything in a module the range of the module. Then the names have to tell. */
function contains(outer: IndexedDefinition, inner: IndexedDefinition): boolean {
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
