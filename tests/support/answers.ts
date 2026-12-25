/** One thing that a text answer says, and which file and line it says it about. */
export interface Row {
  file?: string;
  line?: number;
  text: string;
  /** The title above it: the last line that is not indented and names no file. */
  below: string;
  /** Says more about the row above it, which is indented less. */
  detail: boolean;
}

/** A line that others below it, indented further, belong to. */
interface Around {
  indent: number;
  folder?: string;
  file?: string;
  /** It is a row by itself, so what is below it are details. */
  row?: boolean;
}

/**
 * Reads an answer the way a person does: a name below a folder is a file in it, and a number below a file is a line of it.
 *
 *     src/graph/
 *       walk.ts
 *         12 visit        → src/graph/walk.ts, line 12: visit
 *       paths.ts:40 short → src/graph/paths.ts, line 40: short
 *       edges.ts, nodes.ts
 *     src/ui/: menu.ts, page.ts
 */
export function readAnswer(answer: string, files: ReadonlySet<string>): Row[] {
  const rows: Row[] = [];
  const around: Around[] = [];
  const folders = new Set(
    [...files].flatMap((file) => [...file.matchAll(/\//g)].map((at) => file.slice(0, at.index + 1))),
  );
  let below = '';
  for (const whole of answer.split('\n')) {
    const text = whole.trimStart();
    const indent = whole.length - text.length;
    while (around.length > 0 && around.at(-1)!.indent >= indent) around.pop();
    const { file: owner } = around.at(-1) ?? {};
    const detail = around.some(({ row }) => row);
    const folder = around.findLast((one) => one.folder !== undefined)?.folder ?? '';
    const say = (row: Pick<Row, 'file' | 'line' | 'text'>): unknown => rows.push({ ...row, below, detail });
    if (folders.has(folder + text)) {
      around.push({ indent, folder: folder + text });
      continue;
    }
    const names = namesIn(text, folder, files, folders);
    const [, name, line, range = '', rest = ''] =
      /^(.+?\.\w+)(?::(?=(\d+))(\d+(?:-\d+)?)|(?= {2}))(.*)$/.exec(text) ?? [];
    const named = name !== undefined && files.has(folder + name) ? folder + name : undefined;
    if (names) {
      for (const file of names) say({ file, text: '' });
      if (names.length === 1) around.push({ indent, file: names[0] });
    } else if (named !== undefined) {
      say({ file: named, ...(line ? { line: Number(line) } : {}), text: `${range}${rest}`.trim() });
      around.push({ indent, file: named, row: line !== undefined });
    } else if (owner !== undefined) {
      const at = /^(\d+)(?:-\d+)?(?: |$)/.exec(text);
      say({ file: owner, ...(at ? { line: Number(at[1]) } : {}), text });
    } else {
      if (indent === 0) below = text;
      say({ text });
      around.push({ indent, row: indent > 0 });
    }
  }
  return rows;
}

/** `a.ts, b.ts`, or `src/ui/: a.ts, b.ts` */
function namesIn(
  text: string,
  folder: string,
  files: ReadonlySet<string>,
  folders: ReadonlySet<string>,
): string[] | undefined {
  const [, inner = '', list = ''] = /^(?:(\S+\/): )?(.*)$/.exec(text)!;
  if (inner && !folders.has(folder + inner)) return undefined;
  const names = list.split(', ').map((name) => folder + inner + name);
  return names.every((name) => files.has(name)) ? names : undefined;
}

/** What the answer says it leaves out: `… 12 more files (--full)`, `a, b, … 4 more`, `Nothing names 3 more declarations` and `Repeated code: 9, the worst 5`. */
export const leftOut = (answer: string): number =>
  [
    ...answer.matchAll(
      /(?:…|^Nothing names) (\d+) more\b|: (\d+), the worst (\d+)(?: \(--only [\w-]+\)|\. Every step: .*)?$/gm,
    ),
  ].reduce((sum, [, more, all, worst]) => sum + (more ? Number(more) : Number(all) - Number(worst)), 0);
