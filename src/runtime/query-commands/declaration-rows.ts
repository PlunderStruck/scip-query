import { escapeRegExp } from '../../domain/text-pattern.js';
import type { OutlineNode } from '../../queries/index.js';
import { displayRange } from '../command-kit/render.js';
import { more } from './file-tree.js';

/** What a file declares, with the other files that use each when that is known. */
interface DeclarationNode extends Omit<OutlineNode, 'children'> {
  usedBy?: readonly string[];
  usedThroughBase?: readonly string[];
  children: readonly DeclarationNode[];
}

/** Characters of a signature. */
const SIGNATURE = 100;
/** In a file with more declarations than this, those that nobody else uses are only named. */
const MANY = 40;

/** One row for each declaration, below what it stands in. When they are too many, only the outer ones, with the number inside each. */
export function declarationRows(nodes: readonly DeclarationNode[], limit: number, owner = ''): string[] {
  const all = sizeOf(nodes);
  if (all <= limit) return nestedRows(nodes, '  ', owner, all > MANY && limit !== Infinity);
  const rows = nodes.slice(0, limit).map((node) => {
    const inside = sizeOf(node.children);
    return `  ${row(node, owner)}${inside > 0 ? `  (${inside} inside)` : ''}`;
  });
  return [...rows, ...more(all - rows.length, 'declaration')];
}

const sizeOf = (nodes: readonly DeclarationNode[]): number =>
  nodes.reduce((sum, { children }) => sum + 1 + sizeOf(children), 0);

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
      ]),
    ...(names.length > 0 ? [`${indent}${owner === '' ? 'Only used inside: ' : ''}${names.join(', ')}`] : []),
  ];
}

/** Whether a name is enough: for fields, and for what only this file uses when it is small or one of many. */
function isMinor(node: DeclarationNode, owner: string, short: boolean): boolean {
  const { symbol, startLine, endLine, children, decorators, usedBy = [] } = node;
  if (symbol === null || children.length + decorators.length > 0) return false;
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
