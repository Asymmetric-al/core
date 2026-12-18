import { readFileSync } from "node:fs";
import path from "node:path";

import ts from "typescript";

const REPO_ROOT = path.resolve(import.meta.dirname, "../../../..");

const absolute = (relativePath: string) =>
  path.join(REPO_ROOT, relativePath).replaceAll("\\", "/");

export interface CompilerError {
  file: string;
  line: number;
  code: number;
  message: string;
}

export function repositoryText(relativePath: string): string {
  return readFileSync(absolute(relativePath), "utf-8");
}

export function lineOf(sourceText: string, marker: string): number {
  const matches = sourceText
    .split("\n")
    .flatMap((line, index) => (line.includes(marker) ? [index + 1] : []));

  const [line] = matches;

  if (line === undefined || matches.length !== 1) {
    throw new Error(`Marker ${marker} must occur on exactly one line.`);
  }

  return line;
}

export interface FunctionLines {
  start: number;
  end: number;
  bodyStart: number;
  bodyEnd: number;
}

export function functionLines(sourceText: string, name: string): FunctionLines {
  const sourceFile = ts.createSourceFile(
    "probe.ts",
    sourceText,
    ts.ScriptTarget.ES2022,
    true,
  );

  const declaration = sourceFile.statements.find(
    (statement): statement is ts.FunctionDeclaration =>
      ts.isFunctionDeclaration(statement) && statement.name?.text === name,
  );

  if (!declaration?.body) {
    throw new Error(`Function ${name} with a body was not found.`);
  }

  const lineAt = (position: number) =>
    sourceFile.getLineAndCharacterOfPosition(position).line + 1;

  return {
    start: lineAt(declaration.getStart(sourceFile)),
    end: lineAt(declaration.getEnd()),
    bodyStart: declaration.body.getStart(sourceFile),
    bodyEnd: declaration.body.getEnd(),
  };
}

export function compileVirtualFiles(
  files: Readonly<Record<string, string>>,
): CompilerError[] {
  const virtual = new Map(
    Object.entries(files).map(([relativePath, text]) => [
      absolute(relativePath),
      text,
    ]),
  );

  const options: ts.CompilerOptions = {
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    target: ts.ScriptTarget.ES2022,
    strict: true,
    noEmit: true,
    skipLibCheck: true,
    types: [],
    paths: {
      "@asym/auth/bearer": [absolute("packages/auth/bearer.ts")],
      "@asym/database/request-scope-headers": [
        absolute("packages/database/request-scope-headers.ts"),
      ],
      "@asym/database/session-cookie": [
        absolute("packages/database/session-cookie.ts"),
      ],
      "@asym/database/supabase/admin": [
        absolute("packages/database/supabase/admin.ts"),
      ],
      "@asym/database/supabase/config": [
        absolute("packages/database/supabase/config.ts"),
      ],
      "@asym/database/supabase/server": [
        absolute("packages/database/supabase/server.ts"),
      ],
      "@asym/database/types": [absolute("packages/database/types/index.ts")],
      "@supabase/ssr": [absolute("packages/auth/node_modules/@supabase/ssr")],
      "@supabase/supabase-js": [absolute("node_modules/@supabase/supabase-js")],
      zod: [absolute("packages/api/node_modules/zod")],
    },
  };

  const cache = ts.createModuleResolutionCache(
    REPO_ROOT,
    ts.sys.useCaseSensitiveFileNames
      ? (name) => name
      : (name) => name.toLowerCase(),
    options,
  );

  const host = ts.createCompilerHost(options);
  const originalGetSourceFile = host.getSourceFile.bind(host);
  const originalFileExists = host.fileExists.bind(host);
  const originalReadFile = host.readFile.bind(host);
  const normalized = (fileName: string) => fileName.replaceAll("\\", "/");

  host.fileExists = (fileName) =>
    virtual.has(normalized(fileName)) || originalFileExists(fileName);

  host.readFile = (fileName) =>
    virtual.get(normalized(fileName)) ?? originalReadFile(fileName);

  host.getSourceFile = (fileName, languageVersion, ...rest) => {
    const text = virtual.get(normalized(fileName));

    return text === undefined
      ? originalGetSourceFile(fileName, languageVersion, ...rest)
      : ts.createSourceFile(fileName, text, languageVersion, true);
  };

  host.resolveModuleNameLiterals = (imports, containingFile) =>
    imports.map(({ text }) =>
      ts.resolveModuleName(text, containingFile, options, ts.sys, cache),
    );

  const program = ts.createProgram([...virtual.keys()], options, host);

  return [...virtual.keys()].flatMap((fileName) => {
    const sourceFile = program.getSourceFile(fileName);

    if (!sourceFile) {
      throw new Error(`Virtual file ${fileName} was not loaded.`);
    }

    return ts
      .getPreEmitDiagnostics(program, sourceFile)
      .filter((diag) => diag.category === ts.DiagnosticCategory.Error)
      .map((diag) => ({
        file: path.relative(REPO_ROOT, fileName).replaceAll("\\", "/"),
        line:
          sourceFile.getLineAndCharacterOfPosition(diag.start ?? 0).line + 1,
        code: diag.code,
        message: ts.flattenDiagnosticMessageText(diag.messageText, " "),
      }));
  });
}
