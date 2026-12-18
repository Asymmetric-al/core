import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

import ts from "typescript";

const REPO_ROOT = path.resolve(import.meta.dirname, "../../../..");

export const FIXTURE_PATHS = {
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

type NativeDiagnostic = FixtureDiagnostic & { file: string };

type NativeRun = {
  diagnostics: NativeDiagnostic[];
  programFiles: ReadonlySet<string>;
};

export function inNativeScratch<T>(
  folder: string,
  work: (scratch: string) => T,
): T {
  const scratch = mkdtempSync(path.join(REPO_ROOT, folder, ".native-"));

  try {
    return work(scratch);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

export function runNativeCompiler(
  scratch: string,
  files: readonly string[],
  paths: Readonly<Record<string, readonly string[]>> = FIXTURE_PATHS,
): NativeRun {
  writeFileSync(
    path.join(scratch, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: { ...NATIVE_COMPILER_OPTIONS, paths },
      files: files.map((file) => path.relative(scratch, file)),
    }),
  );

  const result = spawnSync(
    process.execPath,
    [NATIVE_TSC, "--pretty", "false", "--listFiles", "-p", scratch],
    { cwd: REPO_ROOT, encoding: "utf-8", timeout: 60_000 },
  );

  if (result.error) {
    throw result.error;
  }

  const output = `${result.stdout}${result.stderr}`;

  if (result.status === null || ![0, 1, 2].includes(result.status)) {
    throw new Error(`The native compiler failed:\n${output}`);
  }

  const diagnostics: NativeDiagnostic[] = [];
  const programFiles = new Set<string>();

  for (const line of output.split(/\r?\n/)) {
    if (line.trim() === "" || /^\s/.test(line)) {
      continue;
    }

    const match = LOCATED_ERROR.exec(line);

    if (match) {
      const [, file = "", lineNumber = "", code = "", message = ""] = match;

      diagnostics.push({
        file: path.resolve(REPO_ROOT, file),
        code: Number(code),
        line: Number(lineNumber),
        message,
      });
    } else if (path.isAbsolute(line)) {
      programFiles.add(path.resolve(line));
    } else {
      throw new Error(`Unexpected native compiler output: ${line}`);
    }
  }

  const unloaded = files.filter((file) => !programFiles.has(file));

  if (unloaded.length > 0) {
    throw new Error(`The native compiler did not load ${unloaded.join(", ")}`);
  }

  return { diagnostics, programFiles };
}

export function compileNativeFixture(
  sourceText: string,
  fixturePath: string,
): FixtureResult {
  const fileName = path.basename(fixturePath);

  return inNativeScratch(path.dirname(path.dirname(fixturePath)), (scratch) => {
    const fixtureFile = path.join(scratch, fileName);

    writeFileSync(fixtureFile, sourceText);

    const { diagnostics } = runNativeCompiler(scratch, [fixtureFile]);

    return {
      diagnostics: diagnostics
        .filter((diag) => diag.file === fixtureFile)
        .map(({ code, line, message }) => ({ code, line, message })),
      sourceFile: ts.createSourceFile(
        fileName,
        sourceText,
        ts.ScriptTarget.ES2022,
        true,
      ),
    };
  });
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
