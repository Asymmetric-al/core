import { cpSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import ts from "typescript";

import { inNativeScratch } from "../../../setup/native-compiler";
import { FIXTURE_PATHS, runNativeCompiler } from "./generated-client-fixture";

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
    paths: FIXTURE_PATHS,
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

export function compileNativeFiles(
  files: Readonly<Record<string, string>>,
): CompilerError[] {
  const standIns = Object.keys(files).filter((relativePath) =>
    existsSync(absolute(relativePath)),
  );

  const copiedFolders = [
    ...new Set(standIns.map((relativePath) => path.dirname(relativePath))),
  ];

  const copied = (relativePath: string) =>
    copiedFolders.some(
      (folder) =>
        !path.relative(folder, relativePath).startsWith(`..${path.sep}`),
    );

  return inNativeScratch(
    path.relative(REPO_ROOT, path.dirname(import.meta.dirname)),
    (scratch) => {
      for (const folder of copiedFolders) {
        cpSync(absolute(folder), path.join(scratch, folder), {
          recursive: true,
        });
      }

      const placed = Object.entries(files).map(([relativePath, text]) => ({
        file: path.join(
          scratch,
          copied(relativePath) ? relativePath : path.basename(relativePath),
        ),
        relativePath,
        text,
      }));

      for (const { file, text } of placed) {
        writeFileSync(file, text);
      }

      const paths = Object.fromEntries(
        Object.entries(FIXTURE_PATHS).map(([alias, targets]) => [
          alias,
          targets.map((target) => {
            const relativeTarget = path.relative(REPO_ROOT, target);

            return copied(relativeTarget)
              ? path.join(scratch, relativeTarget)
              : target;
          }),
        ]),
      );

      const { diagnostics, programFiles } = runNativeCompiler(
        scratch,
        placed.map(({ file }) => file),
        paths,
      );

      const trackedInProgram = standIns.filter((relativePath) =>
        programFiles.has(path.join(REPO_ROOT, relativePath)),
      );

      if (trackedInProgram.length > 0) {
        throw new Error(
          `The native program still reads the tracked ${trackedInProgram.join(", ")}`,
        );
      }

      return diagnostics.flatMap(({ file, line, code, message }) =>
        placed
          .filter((entry) => entry.file === file)
          .map(({ relativePath }) => ({
            file: relativePath,
            line,
            code,
            message,
          })),
      );
    },
  );
}
