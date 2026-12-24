// The compiler writes paths with `/` on every system.
import { posix } from 'node:path';
import ts from 'typescript';
import type { Files } from './project.js';

const OPTIONS: ts.CompilerOptions = {
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  moduleDetection: ts.ModuleDetectionKind.Force,
  jsx: ts.JsxEmit.Preserve,
  allowJs: true,
  strict: true,
  noEmit: true,
  types: [],
  lib: ['lib.es2022.d.ts', 'lib.dom.d.ts'],
};
const { dirname, join } = posix;
const ROOT = '/project';
const LIBRARY = dirname(ts.getDefaultLibFilePath(OPTIONS));
const parsedLibrary = new Map<string, ts.SourceFile | undefined>();

/** The real compiler's view of a project in memory, to compare answers with. */
export function compile(files: Files, options: ts.CompilerOptions = {}): ts.Program {
  const texts = new Map(Object.entries(files).map(([path, text]) => [join(ROOT, path), text]));
  const folders = new Set([ROOT]);
  for (const path of texts.keys()) for (let at = dirname(path); at !== '/'; at = dirname(at)) folders.add(at);
  const read = (path: string): string | undefined => texts.get(path);
  const host: ts.CompilerHost = {
    getSourceFile(path, language) {
      const text = read(path);
      if (text !== undefined) return ts.createSourceFile(path, text, language, true);
      if (!path.startsWith(LIBRARY)) return undefined;
      if (!parsedLibrary.has(path)) {
        const library = ts.sys.readFile(path);
        parsedLibrary.set(path, library === undefined ? undefined : ts.createSourceFile(path, library, language, true));
      }
      return parsedLibrary.get(path);
    },
    getDefaultLibFileName: (given) => join(LIBRARY, ts.getDefaultLibFileName(given)),
    getDefaultLibLocation: () => LIBRARY,
    writeFile: () => {},
    getCurrentDirectory: () => ROOT,
    getCanonicalFileName: (path) => path,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => '\n',
    fileExists: (path) => texts.has(path),
    readFile: read,
    directoryExists: (path) => folders.has(path),
    getDirectories: () => [],
  };
  const code = [...texts.keys()].filter((path) => /\.[cm]?[jt]sx?$/.test(path));
  return ts.createProgram(code, { ...OPTIONS, ...options }, host);
}

export const pathIn = (file: ts.SourceFile): string => file.fileName.slice(ROOT.length + 1);

/** Everything the compiler has against the project, one line each. */
export function complaints(files: Files, options?: ts.CompilerOptions): string[] {
  const program = compile(files, options);
  return ts.getPreEmitDiagnostics(program).map(({ file, start, messageText }) => {
    const text = ts.flattenDiagnosticMessageText(messageText, ' ');
    return file ? `${pathIn(file)}:${file.getLineAndCharacterOfPosition(start ?? 0).line + 1} ${text}` : text;
  });
}
