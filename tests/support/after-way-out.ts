import ts from 'typescript';
import type { MovedCode, Spot, WayOut } from '../../src/queries/graph/untangle.js';
import { reachable } from './import-graph.js';

/** Code that a plan may send elsewhere: a declaration at the top of a file, or a static member of a class there. */
interface Piece {
  file: string;
  /** With the class in front for its members, and nothing for what else a file runs when it loads. */
  name: string;
  nodes: ts.Node[];
  /** The file it ends up in. New ones are called by their place in the plan. */
  home: string;
  members: Piece[];
}

interface PieceUse {
  user: Piece;
  used: Piece;
  /** Zero-based. */
  line: number;
  changes: boolean;
}

/**
 * Carries out on paper what a plan says about files that import each other in a circle, and tells what is wrong with
 * the result. All that it knows about the code comes from the compiler.
 */
export function wrongWith(
  program: ts.Program,
  paths: readonly string[],
  plan: WayOut,
  pathOf: (file: ts.SourceFile) => string,
): string[] {
  return new Rehearsal(program, paths, plan, pathOf).wrong();
}

const lineOf = (node: ts.Node, at = node.getStart()): number =>
  node.getSourceFile().getLineAndCharacterOfPosition(at).line;
const nameAll = ({ file, name }: Piece): string => `${name || 'what runs'} of ${file}`;

const isAt = (piece: Piece, { file, name }: Spot): boolean => piece.file === file && piece.name === name;

class Rehearsal {
  readonly #checker: ts.TypeChecker;
  readonly #sources = new Map<string, ts.SourceFile>();
  readonly #pieces = new Map<ts.Node, Piece>();
  readonly #uses: PieceUse[] = [];
  /** For each file those it needs in the end, with the reason. */
  readonly #graph = new Map<string, Map<string, string>>();
  readonly #wrong: string[] = [];
  /** Statements that load another file of the circle. */
  readonly #loads = new Set<string>();
  /** For the lines with an import, the files that declare the values it brings. */
  readonly #brings = new Map<string, Set<string>>();

  constructor(
    program: ts.Program,
    paths: readonly string[],
    private readonly plan: WayOut,
    private readonly pathOf: (file: ts.SourceFile) => string,
  ) {
    this.#checker = program.getTypeChecker();
    for (const source of program.getSourceFiles())
      if (paths.includes(pathOf(source))) this.#sources.set(pathOf(source), source);
    for (const [path, source] of this.#sources) this.#takeApart(path, source);
    this.#move();
    for (const source of this.#sources.values()) for (const statement of source.statements) this.#read(statement);
    this.#checkDetours();
    this.#checkUses();
  }

  wrong(): string[] {
    for (const file of this.#graph.keys()) {
      const way = this.#wayAround(file);
      if (way) this.#wrong.push(`${file} still needs itself: ${way.join('; ')}`);
    }
    this.#checkOrder();
    return this.#wrong;
  }

  /** Why a file needs itself, step by step on the shortest way. */
  #wayAround(start: string): string[] | undefined {
    const ways = new Map<string, string[]>([[start, []]]);
    for (const [file, way] of ways)
      for (const [target, why] of this.#graph.get(file) ?? []) {
        if (target === start) return [...way, why];
        if (!ways.has(target)) ways.set(target, [...way, why]);
      }
    return undefined;
  }

  #add(file: string, name: string, nodes: ts.Node[]): Piece {
    const piece: Piece = { file, name, nodes, home: file, members: [] };
    for (const node of nodes) this.#pieces.set(node, piece);
    return piece;
  }

  #takeApart(path: string, source: ts.SourceFile): void {
    this.#add(path, '', [source]);
    const byName = new Map<string, Piece>();
    for (const statement of source.statements) {
      if (ts.isVariableStatement(statement)) {
        // Names that are unpacked together cannot part.
        for (const declaration of statement.declarationList.declarations) {
          const names = boundNames(declaration.name);
          if (names.length === 1) this.#add(path, names[0]!, [declaration]);
        }
        continue;
      }
      if (ts.isExportAssignment(statement) && !ts.isIdentifier(statement.expression)) {
        this.#add(path, 'default', [statement]);
        continue;
      }
      const isNamed =
        ts.isFunctionDeclaration(statement) ||
        ts.isClassDeclaration(statement) ||
        ts.isEnumDeclaration(statement) ||
        ts.isModuleDeclaration(statement);
      if (!isNamed) continue;
      const name = statement.name?.text ?? 'default';
      const known = byName.get(name);
      if (known) {
        known.nodes.push(statement);
        this.#pieces.set(statement, known);
        continue;
      }
      const piece = this.#add(path, name, [statement]);
      byName.set(name, piece);
      if (ts.isClassDeclaration(statement)) piece.members = this.#membersOf(path, name, statement);
    }
  }

  #membersOf(path: string, name: string, node: ts.ClassDeclaration): Piece[] {
    return node.members.flatMap((member) => {
      const isStatic = ts.canHaveModifiers(member) && ts.getModifiers(member)?.some(({ kind }) => kind === STATIC);
      const isPiece = isStatic && member.name && (ts.isIdentifier(member.name) || ts.isPrivateIdentifier(member.name));
      return isPiece ? [this.#add(path, `${name}.${(member.name as ts.Identifier).text}`, [member])] : [];
    });
  }

  #move(): void {
    const homes = new Map<Piece, string>();
    this.plan.layers.forEach(({ file, takes }, at) => {
      for (const moved of takes) {
        const piece = this.#pieceAt(moved);
        const home = file ?? `new file ${at}`;
        if (!piece) this.#wrong.push(`nothing to move at ${JSON.stringify(moved)}`);
        else if (homes.has(piece) && homes.get(piece) !== home) this.#wrong.push(`${nameAll(piece)} moves twice`);
        else homes.set(piece, home);
      }
    });
    for (const [piece, home] of homes) piece.home = home;
    for (const { takes } of this.plan.layers)
      for (const moved of takes) {
        const piece = this.#pieceAt(moved);
        const without = piece?.members.filter((member) => {
          if (homes.has(member)) return homes.get(member) !== piece.home;
          if (moved.without?.includes(member.name)) return true;
          member.home = piece.home;
          return false;
        });
        const told = [...(moved.without ?? [])].sort();
        const real = (without ?? []).map(({ name }) => name).sort();
        if (told.join() !== real.join()) this.#wrong.push(`${moved.name} goes without ${real}, not ${told}`);
      }
  }

  /** The declaration with the name and the lines that the plan gives. */
  #pieceAt({ file, name, startLine, endLine }: MovedCode): Piece | undefined {
    for (const piece of new Set(this.#pieces.values())) {
      if (piece.file !== file || piece.name !== name) continue;
      // Overloads that follow each other have the lines of all.
      const isStart = piece.nodes.some((node) => {
        const outer = ts.isVariableDeclaration(node) ? node.parent.parent : node;
        return startLine <= lineOf(node) && startLine >= lineOf(outer, outer.getFullStart());
      });
      const isThere = isStart && piece.nodes.some((node) => endLine === lineOf(node, node.end));
      if (isThere) return piece;
    }
    return undefined;
  }

  #around(node: ts.Node): Piece | undefined {
    for (let at: ts.Node | undefined = node; at; at = at.parent) {
      const piece = this.#pieces.get(at);
      if (piece) return piece;
    }
    return undefined;
  }

  #leads(from: string, to: string, why: string): void {
    if (from === to) return;
    const targets = this.#graph.get(from) ?? new Map<string, string>();
    this.#graph.set(from, targets);
    if (!targets.has(to)) targets.set(to, `${from} needs ${to} because ${why}`);
  }

  #read(node: ts.Node): void {
    if (ts.isImportDeclaration(node)) return this.#readImport(node);
    if (ts.isExportDeclaration(node)) return this.#readExport(node);
    if (isOnlyType(node)) return;
    // Who uses what is exported goes to where it is.
    if (ts.isExportAssignment(node) && ts.isIdentifier(node.expression) && this.#isOwn(node.expression)) return;
    if (ts.isHeritageClause(node)) {
      if (node.token === ts.SyntaxKind.ExtendsKeyword) for (const { expression } of node.types) this.#read(expression);
      return;
    }
    if (ts.isTypeNode(node)) return;
    if (ts.isIdentifier(node)) this.#readName(node);
    ts.forEachChild(node, (child) => this.#read(child));
  }

  #isOwn(name: ts.Identifier): boolean {
    const symbol = this.#checker.getSymbolAtLocation(name);
    return !symbol || !(symbol.flags & ts.SymbolFlags.Alias);
  }

  /** A use of a name in code that runs. */
  #readName(node: ts.Identifier): void {
    const { parent } = node;
    if (ts.isPropertyAccessExpression(parent) && parent.name === node) return;
    if (ts.isBindingElement(parent) && parent.propertyName === node) return;
    const symbol = ts.isShorthandPropertyAssignment(parent)
      ? this.#checker.getShorthandAssignmentValueSymbol(parent)
      : this.#checker.getSymbolAtLocation(node);
    const user = this.#around(node)!;
    if (!symbol || symbol.declarations?.some((one) => (one as ts.NamedDeclaration).name === node)) return;
    const used = this.#meant(node, symbol);
    if (used === undefined) return;
    if (used === null) return this.#readWhole(symbol, user, lineOf(node));
    this.#readBarrel(symbol, user, used.file);
    this.#uses.push({ user, used, line: lineOf(node), changes: isChanged(node) });
  }

  /** What a name is about, together with the member after it. Null for a whole file. */
  #meant(node: ts.Identifier, symbol: ts.Symbol): Piece | null | undefined {
    let place: ts.Node = node;
    let target = this.#resolved(symbol);
    let piece = this.#pieceOf(target);
    while (ts.isPropertyAccessExpression(place.parent) && place.parent.expression === place) {
      const isWhole = (target.flags & ts.SymbolFlags.ValueModule) !== 0;
      const member = this.#checker.getSymbolAtLocation(place.parent.name);
      const next = member && this.#pieceOf(this.#resolved(member));
      if (!isWhole && (!next || !piece?.members.includes(next))) break;
      if (!member) return undefined;
      target = this.#resolved(member);
      piece = next;
      place = place.parent;
    }
    return target.flags & ts.SymbolFlags.ValueModule && target.valueDeclaration?.kind === ts.SyntaxKind.SourceFile
      ? null
      : piece;
  }

  #resolved = (symbol: ts.Symbol): ts.Symbol =>
    symbol.flags & ts.SymbolFlags.Alias ? this.#checker.getAliasedSymbol(symbol) : symbol;

  #pieceOf(symbol: ts.Symbol): Piece | undefined {
    if (!(symbol.flags & ts.SymbolFlags.Value)) return undefined;
    for (const declaration of symbol.declarations ?? []) {
      if (ts.isSourceFile(declaration) || ts.findAncestor(declaration, isOnlyType)) continue;
      const piece = this.#around(declaration);
      if (piece) return piece;
    }
    return undefined;
  }

  /** The import statement that brings a name leads to a file of its own when another one declares it. */
  #readBarrel(symbol: ts.Symbol, user: Piece, declared: string): void {
    const statement = symbol.declarations?.map((one) => ts.findAncestor(one, ts.isImportDeclaration)).find(Boolean);
    if (!statement || user.home !== user.file || this.#isDetour(statement)) return;
    const through = this.#targetOf(statement.moduleSpecifier);
    if (through && declared !== through) this.#leads(user.home, through, `${nameAll(user)} imports from there`);
  }

  /** What a file only passes on is what the file itself uses. */
  #readWhole(symbol: ts.Symbol, user: Piece, line: number): void {
    const module = this.#resolved(symbol);
    const whole = module.valueDeclaration && this.#pieces.get(module.valueDeclaration);
    if (!whole) return;
    const all = this.#checker.getExportsOfModule(module).map((one) => this.#pieceOf(this.#resolved(one)));
    for (const used of new Set([whole, ...all]))
      if (used?.file === whole.file) this.#uses.push({ user, used, line, changes: false });
  }

  #isDetour(statement: ts.ImportDeclaration): boolean {
    const [from, line] = [this.#around(statement)!.file, lineOf(statement.moduleSpecifier)];
    return this.plan.detours.some((one) => one.from === from && one.line === line);
  }

  #targetOf(specifier: ts.Expression | undefined): string | undefined {
    const symbol = specifier && this.#checker.getSymbolAtLocation(specifier);
    const source = symbol?.valueDeclaration;
    return source && [...this.#sources].find(([, one]) => one === source)?.[0];
  }

  #readImport(node: ts.ImportDeclaration): void {
    const target = this.#targetOf(node.moduleSpecifier);
    if (!target) return;
    if (!node.importClause) return this.#leadsBy(node, target);
    const { name, namedBindings } = node.importClause;
    const names = [name, ...(namedBindings && ts.isNamedImports(namedBindings) ? namedBindings.elements : [])];
    const place = `${this.#around(node)!.file}:${lineOf(node.moduleSpecifier)} ${target}`;
    const brings = this.#brings.get(place) ?? new Set();
    this.#brings.set(place, brings);
    for (const one of names) {
      const symbol = one && this.#checker.getSymbolAtLocation(ts.isImportSpecifier(one) ? one.name : one);
      if (symbol) this.#noteValue(this.#resolved(symbol), brings);
    }
    if (!namedBindings || !ts.isNamespaceImport(namedBindings)) return;
    const visit = (one: ts.Node): void => {
      if (ts.isPropertyAccessExpression(one) && ts.isIdentifier(one.expression) && !ts.findAncestor(one, ts.isTypeNode))
        if (one.expression.text === namedBindings.name.text) {
          const member = this.#checker.getSymbolAtLocation(one.name);
          if (member) this.#noteValue(this.#resolved(member), brings);
        }
      ts.forEachChild(one, visit);
    };
    visit(node.getSourceFile());
  }

  #noteValue(symbol: ts.Symbol, files: Set<string>): void {
    const source = symbol.flags & ts.SymbolFlags.Value ? symbol.valueDeclaration?.getSourceFile() : undefined;
    if (!source) return;
    const path = this.pathOf(source);
    files.add(/.*node_modules\/((?:@[^/]+\/)?[^/]+)/.exec(path)?.[1] ?? path);
  }

  /** A statement that loads another file. The plan names one of those that lead there, and means all. */
  #leadsBy(statement: ts.ImportDeclaration | ts.ExportDeclaration, target: string): void {
    const user = this.#around(statement)!;
    this.#loads.add(`${user.file}:${lineOf(statement.moduleSpecifier!)} ${target}`);
    if (!this.#isGivenUp(user, this.#pieces.get(this.#sources.get(target)!)!))
      this.#leads(user.file, target, 'it loads it');
  }

  #isGivenUp = (user: Piece, used: Piece): boolean =>
    this.plan.loops.some(({ from, to }) => isAt(user, from) && isAt(used, to));

  #readExport(node: ts.ExportDeclaration): void {
    if (node.isTypeOnly) return;
    const user = this.#around(node)!;
    const target = this.#targetOf(node.moduleSpecifier);
    const line = lineOf(node.moduleSpecifier ?? node);
    const exported = this.#exportedBy(node);
    // `export { name } from` follows the name, unless the file that it names has it from somewhere else.
    const isAbout = exported.some(({ used }) => used?.file === target);
    if (target && (!node.exportClause || !isAbout)) this.#leadsBy(node, target);
    for (const { used, at } of exported)
      if (used && used.file !== user.file)
        for (const one of new Set([at, line])) this.#uses.push({ user, used, line: one, changes: false });
  }

  /** What a statement passes on, with the lines that say so. */
  #exportedBy({ exportClause, moduleSpecifier }: ts.ExportDeclaration): { used: Piece | undefined; at: number }[] {
    const pieceOf = (symbol: ts.Symbol | undefined): Piece | undefined =>
      symbol && this.#pieceOf(this.#resolved(symbol));
    if (exportClause && ts.isNamedExports(exportClause))
      return exportClause.elements.map((one) => ({
        used: pieceOf(this.#checker.getExportSpecifierLocalTargetSymbol(one)),
        at: lineOf(one),
      }));
    const module = moduleSpecifier && this.#checker.getSymbolAtLocation(moduleSpecifier);
    const all = module ? this.#checker.getExportsOfModule(module) : [];
    // What the other file has from somewhere else is up to that one.
    const target = this.#targetOf(moduleSpecifier);
    return all
      .map((one) => ({ used: pieceOf(one), at: lineOf(moduleSpecifier!) }))
      .filter(({ used }) => used?.file === target);
  }

  #checkDetours(): void {
    for (const detour of this.plan.detours) {
      const { from, line, through, to } = detour;
      const brings = this.#brings.get(`${from}:${line} ${through}`);
      const real = [...(brings ?? [])].filter((file) => file !== from && file !== through);
      // Of a package the index does not know whether a name is only a type.
      const isWrong =
        !brings || real.some((one) => !to.includes(one)) || to.some((one) => /\.\w+$/.test(one) && !real.includes(one));
      if (isWrong) this.#wrong.push(`${JSON.stringify(detour)} brings what ${real} declare`);
    }
  }

  #checkUses(): void {
    for (const { from, to } of this.plan.loops) {
      if (this.#loads.has(`${from.file}:${from.line} ${to.file}`) && !from.name && !to.name) continue;
      const isThere = this.#uses.some(
        ({ user, used, line }) => isAt(user, from) && isAt(used, to) && line === from.line,
      );
      if (!isThere) this.#wrong.push(`no use to give up at ${JSON.stringify([from, to])}`);
    }
    this.#checkLoops();
    for (const { user, used, changes } of this.#uses) {
      if (this.#isGivenUp(user, used)) continue;
      this.#leads(user.home, used.home, `${nameAll(user)} uses ${nameAll(used)}`);
      if (changes && user.home !== used.home) this.#wrong.push(`${nameAll(user)} changes ${nameAll(used)} from afar`);
    }
  }

  /** Only a use without which code would no longer need itself has to be given up. */
  #checkLoops(): void {
    const graph = new Map<string, Set<string>>();
    const link = (from: string, to: string): void => void graph.set(from, (graph.get(from) ?? new Set()).add(to));
    const keyOf = ({ file, name }: Piece | Spot): string => `${name} of ${file}`;
    for (const { user, used, changes } of this.#uses) {
      link(keyOf(user), keyOf(used));
      if (changes) link(keyOf(used), keyOf(user));
    }
    for (const piece of this.#pieces.values()) for (const member of piece.members) link(keyOf(piece), keyOf(member));
    for (const load of this.#loads) {
      const [from, to] = load.split(/:\d+ /) as [string, string];
      link(` of ${from}`, ` of ${to}`);
    }
    for (const { from, to } of this.plan.loops)
      if (!reachable(graph, keyOf(to)).has(keyOf(from))) this.#wrong.push(`${keyOf(from)} may use ${keyOf(to)}`);
  }

  #checkOrder(): void {
    const places = new Map(this.plan.layers.map(({ file }, at) => [file ?? `new file ${at}`, at]));
    if (places.size !== this.plan.layers.length) this.#wrong.push('a file is in the plan twice');
    for (const [from, targets] of this.#graph)
      for (const [to, why] of targets) if (places.get(to)! > places.get(from)!) this.#wrong.push(`too low: ${why}`);
  }
}

const isOnlyType = (node: ts.Node): boolean => ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node);

const STATIC = ts.SyntaxKind.StaticKeyword;

const boundNames = (name: ts.BindingName): string[] =>
  ts.isIdentifier(name)
    ? [name.text]
    : name.elements.flatMap((element) => (ts.isBindingElement(element) ? boundNames(element.name) : []));

function isChanged(node: ts.Identifier): boolean {
  const { parent } = node;
  if (ts.isBinaryExpression(parent))
    return (
      parent.left === node &&
      parent.operatorToken.kind >= FIRST_ASSIGNMENT &&
      parent.operatorToken.kind <= LAST_ASSIGNMENT
    );
  if (ts.isPostfixUnaryExpression(parent)) return true;
  return (
    ts.isPrefixUnaryExpression(parent) &&
    (parent.operator === ts.SyntaxKind.PlusPlusToken || parent.operator === ts.SyntaxKind.MinusMinusToken)
  );
}
const FIRST_ASSIGNMENT = ts.SyntaxKind.FirstAssignment;
const LAST_ASSIGNMENT = ts.SyntaxKind.LastAssignment;
