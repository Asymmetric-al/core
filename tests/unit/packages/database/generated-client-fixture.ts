import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

import ts from "typescript";

const REPO_ROOT = path.resolve(import.meta.dirname, "../../../..");

const FIXTURE_PATHS = {
  "@asym/auth/bearer": [path.join(REPO_ROOT, "packages/auth/bearer.ts")],
  "@asym/database/request-scope-headers": [
    path.join(REPO_ROOT, "packages/database/request-scope-headers.ts"),
  ],
  "@asym/database/session-cookie": [
    path.join(REPO_ROOT, "packages/database/session-cookie.ts"),
  ],
  "@asym/database/supabase/admin": [
    path.join(REPO_ROOT, "packages/database/supabase/admin.ts"),
  ],
  "@asym/database/supabase/config": [
    path.join(REPO_ROOT, "packages/database/supabase/config.ts"),
  ],
  "@asym/database/supabase/server": [
    path.join(REPO_ROOT, "packages/database/supabase/server.ts"),
  ],
  "@asym/database/types": [
    path.join(REPO_ROOT, "packages/database/types/index.ts"),
  ],
  "@supabase/ssr": [
    path.join(REPO_ROOT, "packages/auth/node_modules/@supabase/ssr"),
  ],
  "@supabase/supabase-js": [
    path.join(REPO_ROOT, "node_modules/@supabase/supabase-js"),
  ],
  zod: [path.join(REPO_ROOT, "packages/api/node_modules/zod")],
};

const NATIVE_COMPILER_OPTIONS = {
  module: "esnext",
  moduleResolution: "bundler",
  target: "es2022",
  strict: true,
  noEmit: true,
  skipLibCheck: true,
  types: [],
  paths: FIXTURE_PATHS,
};

const NATIVE_TSC = path.join(
  REPO_ROOT,
  "node_modules/@typescript/native/lib/tsc.js",
);

const LOCATED_ERROR = /^(.+)\((\d+),\d+\): error TS(\d+): (.*)$/;

type FixtureDiagnostic = { code: number; line: number; message: string };

type FixtureResult = {
  diagnostics: FixtureDiagnostic[];
  sourceFile: ts.SourceFile;
};

export function compileVirtualFixture(
  sourceText: string,
  fixturePath: string,
): FixtureResult {
  const virtualFile = path.join(REPO_ROOT, fixturePath).replaceAll("\\", "/");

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

  host.fileExists = (fileName) =>
    fileName.replaceAll("\\", "/") === virtualFile ||
    originalFileExists(fileName);

  host.readFile = (fileName) =>
    fileName.replaceAll("\\", "/") === virtualFile
      ? sourceText
      : originalReadFile(fileName);

  host.getSourceFile = (fileName, languageVersion, ...rest) => {
    const normalized = fileName.replaceAll("\\", "/");

    if (normalized === virtualFile) {
      return ts.createSourceFile(fileName, sourceText, languageVersion, true);
    }

    return originalGetSourceFile(fileName, languageVersion, ...rest);
  };

  host.resolveModuleNameLiterals = (imports, containingFile) =>
    imports.map(({ text }) =>
      ts.resolveModuleName(text, containingFile, options, ts.sys, cache),
    );

  const program = ts.createProgram([virtualFile], options, host);
  const sourceFile = program.getSourceFile(virtualFile);

  if (!sourceFile) {
    throw new Error("Virtual fixture source file was not loaded.");
  }

  const diagnostics = ts
    .getPreEmitDiagnostics(program, sourceFile)
    .filter((diag) => diag.category === ts.DiagnosticCategory.Error)
    .map((diag) => {
      const start = diag.start ?? 0;
      const { line } = sourceFile.getLineAndCharacterOfPosition(start);

      return {
        code: diag.code,
        line: line + 1,
        message: ts.flattenDiagnosticMessageText(diag.messageText, " "),
      };
    });

  return { diagnostics, sourceFile };
}

export function compileNativeFixture(
  sourceText: string,
  fixturePath: string,
): FixtureResult {
  const fileName = path.basename(fixturePath);

  const scratch = mkdtempSync(
    path.join(REPO_ROOT, path.dirname(path.dirname(fixturePath)), ".native-"),
  );

  try {
    writeFileSync(path.join(scratch, fileName), sourceText);
    writeFileSync(
      path.join(scratch, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: NATIVE_COMPILER_OPTIONS,
        files: [fileName],
      }),
    );

    const result = spawnSync(
      process.execPath,
      [NATIVE_TSC, "--pretty", "false", "-p", scratch],
      { cwd: REPO_ROOT, encoding: "utf-8", timeout: 60_000 },
    );

    if (result.error) {
      throw result.error;
    }

    const output = `${result.stdout}${result.stderr}`;

    if (result.status === null || ![0, 1, 2].includes(result.status)) {
      throw new Error(`The native compiler failed:\n${output}`);
    }

    const diagnostics: FixtureDiagnostic[] = [];

    for (const line of output.split(/\r?\n/)) {
      if (line.trim() === "" || /^\s/.test(line)) {
        continue;
      }

      const match = LOCATED_ERROR.exec(line);

      if (!match) {
        throw new Error(`Unexpected native compiler output: ${line}`);
      }

      const [, file = "", lineNumber = "", code = "", message = ""] = match;

      if (path.resolve(REPO_ROOT, file) === path.join(scratch, fileName)) {
        diagnostics.push({
          code: Number(code),
          line: Number(lineNumber),
          message,
        });
      }
    }

    return {
      diagnostics,
      sourceFile: ts.createSourceFile(
        fileName,
        sourceText,
        ts.ScriptTarget.ES2022,
        true,
      ),
    };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

export function lineRangeForFunction(
  sourceFile: ts.SourceFile,
  name: string,
): { startLine: number; endLine: number } {
  const findRange = (
    node: ts.Node,
  ): { startLine: number; endLine: number } | undefined => {
    if (ts.isFunctionDeclaration(node) && node.name?.text === name) {
      const start = sourceFile.getLineAndCharacterOfPosition(node.getStart());
      const end = sourceFile.getLineAndCharacterOfPosition(node.getEnd());

      return { startLine: start.line + 1, endLine: end.line + 1 };
    }

    return ts.forEachChild(node, findRange);
  };

  const range = findRange(sourceFile);

  if (!range) {
    throw new Error(`Function ${name} not found in virtual fixture.`);
  }

  return range;
}
