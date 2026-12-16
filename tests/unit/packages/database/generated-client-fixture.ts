import path from "node:path";

import ts from "typescript";

const REPO_ROOT = path.resolve(import.meta.dirname, "../../../..");

export function compileVirtualFixture(sourceText: string, fixturePath: string) {
  const virtualFile = path.join(REPO_ROOT, fixturePath).replaceAll("\\", "/");

  const options: ts.CompilerOptions = {
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    target: ts.ScriptTarget.ES2022,
    strict: true,
    noEmit: true,
    skipLibCheck: true,
    types: [],
    paths: {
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
