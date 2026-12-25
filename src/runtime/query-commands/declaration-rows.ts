import { escapeRegExp } from '../../domain/text-pattern.js';
import type { OutlineNode } from '../../queries/index.js';
import { displayRange } from '../command-kit/render.js';
import { more } from './file-tree.js';

/** What a file declares, with the other files that use each when that is known. */
interface DeclarationNode extends Omit<OutlineNode, 'children'> {
  usedBy?: readonly string[];
  usedThroughBase?: readonly string[];
  children: readonly DeclarationNode[];
  /** Declarations in it that are not listed, for lack of room. */
  omitted?: number;
}

/** Characters of a signature. */
const SIGNATURE = 100;
/** In a file with more declarations than this, those that nobody else uses are only named. */
const MANY = 40;
/** Characters all rows together may have before `--full`. */
const ROOM = 7000;

/** One row for each declaration, below what it stands in. When there is no room for all, those that most files use. */
export function declarationRows(nodes: readonly DeclarationNode[], full: boolean, owner = ''): string[] {
  if (full) return nestedRows(nodes, '  ', owner, false);
  const all = outerFirst(nodes);
  const byUse = all.toSorted((left, right) => usesOf(right) - usesOf(left));
  const most = (number: number): string[] => {
    const { children, omitted } = only(nodes, new Set(byUse.slice(0, number)));
    return [...nestedRows(children, '  ', owner, all.length > MANY), ...more(omitted, 'declaration')];
  };
  // Every row has more than eight characters.
  let [fits, tooMany] = [0, Math.min(all.length, ROOM / 8) + 1];
  while (fits + 1 < tooMany) {
    const number = Math.floor((fits + tooMany) / 2);
    if (lengthOf(most(number)) <= ROOM) fits = number;
    else tooMany = number;
  }
  return most(fits);
}

const lengthOf = (rows: readonly string[]): number => rows.reduce((sum, { length }) => sum + length + 1, 0);

const usesOf = ({ usedBy = [], usedThroughBase = [] }: DeclarationNode): number =>
  usedBy.length + usedThroughBase.length;

const outerFirst = (nodes: readonly DeclarationNode[]): DeclarationNode[] =>
  nodes.length === 0 ? [] : [...nodes, ...outerFirst(nodes.flatMap(({ children }) => children))];

/** The declarations to keep, with what they stand in, and how many others there are at this level and below. */
function only(
  nodes: readonly DeclarationNode[],
  kept: ReadonlySet<DeclarationNode>,
): { children: DeclarationNode[]; omitted: number } {
  const children: DeclarationNode[] = [];
  let omitted = 0;
  for (const node of nodes) {
    const inside = only(node.children, kept);
    if (kept.has(node) || inside.children.length > 0) children.push({ ...node, ...inside });
    else omitted += 1 + inside.omitted;
  }
  return { children, omitted };
}

function nestedRows(nodes: readonly DeclarationNode[], indent: string, owner: string, short: boolean): string[] {
  const together = nodes.filter((node) => isMinor(node, owner, short));
  const named = together.length > 1 ? together : [];
  const names = named.map(
    (node) => `${nameIn(node, owner)} ${displayRange(node.startLine, node.endLine)}${users(node)}`,
  );
  return [
    ...nodes
      .filter((node) => !named.includes(node))
      .flatMap((node) => [
        `${indent}${row(node, owner)}`,
        ...nestedRows(node.children, `${indent}  `, node.shortName, short),
        ...more(node.omitted ?? 0, 'declaration', `${indent}  `),
      ]),
    ...(names.length > 0 ? [`${indent}${owner === '' ? 'Only used inside: ' : ''}${names.join(', ')}`] : []),
  ];
}

/** Whether a name is enough: for fields, and for what only this file uses when it is small or one of many. */
function isMinor(node: DeclarationNode, owner: string, short: boolean): boolean {
  const { symbol, startLine, endLine, children, omitted = 0, decorators, usedBy = [] } = node;
  if (symbol === null || children.length + omitted + decorators.length > 0) return false;
  const isSmall = !symbol.endsWith(').') && endLine - startLine < 3;
  return usedBy.length === 0 ? short || isSmall : isSmall && owner !== '';
}

/** `45-60 function parse(text: string): Node (5)` */
function row(node: DeclarationNode, owner: string): string {
  const name = nameIn(node, owner);
  const signature = node.signature
    ?.replace('(enum member) ', '')
    .replace(/([([{<]) /g, '$1')
    .replace(/,? ([)\]>])/g, '$1');
  const leaf = name.slice(name.lastIndexOf('.') + 1).replace(/\(\)$/, '');
  const named = signature && new RegExp(`(?<![\\w$])${escapeRegExp(leaf)}(?![\\w$])`).test(signature);
  const whole = [...node.decorators, named ? signature : `${name}${signature ? `  ${signature}` : ''}`].join(' ');
  const short = whole.length > SIGNATURE ? `${whole.slice(0, SIGNATURE - 1)}…` : whole;
  return `${displayRange(node.startLine, node.endLine)} ${short}${users(node)}`;
}

/** `push()` for `Stack.push()` in `Stack`. */
function nameIn({ shortName }: DeclarationNode, owner: string): string {
  const inside = [`${owner}.`, `${owner.replace(/\(\)$/, '')}.`].find((prefix) => shortName.startsWith(prefix));
  return shortName.slice(inside?.length ?? 0).replace('<constructor>', 'constructor');
}

const users = ({ usedBy = [], usedThroughBase = [] }: DeclarationNode): string => {
  const counts = [
    ...(usedBy.length > 0 ? [`${usedBy.length}`] : []),
    ...(usedThroughBase.length > 0 ? [`?${usedThroughBase.length}`] : []),
  ];
  return counts.length > 0 ? ` (${counts.join(', ')})` : '';
};
