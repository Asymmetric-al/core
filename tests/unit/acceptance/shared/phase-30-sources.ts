import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

import ts from "typescript";
import { z } from "zod";

export type Sources = ReadonlyMap<string, string>;

export const DOMAIN = "packages/api/src/admin/imports-migration/";
export const WRAPPER = `${DOMAIN}with-imports-operation.ts`;

const ROOT = path.resolve(import.meta.dirname, "../../../..");

const read = (file: string) => readFileSync(path.join(ROOT, file), "utf-8");

const PHASE_30_FOLDER = /(?:^|\/)(?:imports-migration|data-tools)(?:\/|$)/;
const ROUTE_FILE = /^apps\/[^/]+\/app\/(?:.+\/)?route\.tsx?$/;
const TEST_FILE = /(?:^|\/)(?:tests|__tests__|e2e)\/|\.(?:test|spec)\./;

const manifest = z.looseObject({
  exports: z.record(
    z.string(),
    z.union([z.string(), z.record(z.string(), z.string())]),
  ),
});

const packageExports = new Map(
  ["api", "lib"].map((name) => [
    name,
    manifest.parse(JSON.parse(read(`packages/${name}/package.json`))).exports,
  ]),
);

function findPackageTarget(specifier: string): string | undefined {
  const [, name = "", rest = ""] =
    /^@asym\/([^/]+)(\/.*)?$/.exec(specifier) ?? [];

  for (const [key, target] of Object.entries(packageExports.get(name) ?? {})) {
    const file = z.string().safeParse(target).data;
    const [before = "", after] = key.slice(1).split("*");

    if (file !== undefined && after === undefined && before === rest) {
      return path.posix.join("packages", name, file);
    }

    if (
      file !== undefined &&
      after !== undefined &&
      rest.startsWith(before) &&
      rest.endsWith(after)
    ) {
      const matched = rest.slice(before.length, rest.length - after.length);

      return path.posix.join("packages", name, file.replace("*", matched));
    }
  }

  return undefined;
}

const targetsBySpecifier = new Map<string, string | undefined>();

function packageTarget(specifier: string): string | undefined {
  if (!targetsBySpecifier.has(specifier)) {
    targetsBySpecifier.set(specifier, findPackageTarget(specifier));
  }

  return targetsBySpecifier.get(specifier);
}

function importPath(from: string, specifier: string): string {
  if (specifier.startsWith(".")) {
    return path.posix.join(path.posix.dirname(from), specifier);
  }

  if (specifier.startsWith("@/")) {
    return path.posix.join(
      from.split("/").slice(0, 2).join("/"),
      specifier.slice(2),
    );
  }

  return packageTarget(specifier) ?? specifier;
}

export function resolutionCandidates(from: string, specifier: string) {
  const base = importPath(from, specifier);

  return [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    `${base}/index.ts`,
    `${base}/index.tsx`,
    base.replace(/\.js$/, ".ts"),
  ];
}

export function resolve(
  sources: Sources,
  from: string,
  specifier: string,
): string | undefined {
  return resolutionCandidates(from, specifier).find((file) =>
    sources.has(file),
  );
}

export const parse = (file: string, text: string) =>
  ts.createSourceFile(
    file,
    text,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );

const importsByText = new Map<string, readonly string[]>();

export function importsOf(text: string): readonly string[] {
  const known = importsByText.get(text);

  if (known !== undefined) {
    return known;
  }

  const found = ts
    .preProcessFile(text, true, true)
    .importedFiles.map((file) => file.fileName);

  importsByText.set(text, found);

  return found;
}

export function repositorySources(): Sources {
  const files = execFileSync(
    "git",
    ["ls-files", "-co", "--exclude-standard", "--", "apps", "packages"],
    { cwd: ROOT, encoding: "utf-8", maxBuffer: 32 * 1024 * 1024 },
  )
    .split("\n")
    .filter(
      (file) =>
        /\.tsx?$/.test(file) &&
        !file.endsWith(".d.ts") &&
        !file.endsWith(".generated.ts") &&
        !TEST_FILE.test(file) &&
        ts.sys.fileExists(path.join(ROOT, file)),
    );

  return new Map(files.map((file) => [file, read(file)]));
}

export function inPhase30Folder(file: string): boolean {
  return PHASE_30_FOLDER.test(path.posix.dirname(file));
}

export function phase30Files(sources: Sources) {
  const importers = new Map<string, string[]>();
  const modules = new Set<string>();

  for (const [file, text] of sources) {
    if (inPhase30Folder(file)) {
      modules.add(file);
    }

    for (const specifier of importsOf(text)) {
      const imported = resolve(sources, file, specifier);

      if (imported !== undefined) {
        importers.set(imported, [...(importers.get(imported) ?? []), file]);

        if (imported.startsWith(DOMAIN)) {
          modules.add(file);
        }
      }
    }
  }

  const reaching = new Set(modules);

  for (const file of reaching) {
    for (const importer of importers.get(file) ?? []) {
      reaching.add(importer);
    }
  }

  return {
    modules,
    routes: [...reaching].filter((file) => ROUTE_FILE.test(file)),
  };
}

export function calledName(node: ts.Expression): string {
  if (ts.isIdentifier(node)) {
    return node.text;
  }

  return ts.isPropertyAccessExpression(node) ? node.name.text : "";
}

interface OperationCall {
  readonly name: string;
  readonly handler: ts.ArrowFunction | ts.FunctionExpression | undefined;
}

export function operationCalls(
  tree: ts.SourceFile,
  names: ReadonlySet<string>,
): OperationCall[] {
  const calls: OperationCall[] = [];

  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && names.has(calledName(node.expression))) {
      const [handler] = node.arguments;

      calls.push({
        name: calledName(node.expression),
        handler:
          handler !== undefined &&
          (ts.isArrowFunction(handler) || ts.isFunctionExpression(handler))
            ? handler
            : undefined,
      });
    }

    ts.forEachChild(node, visit);
  };

  visit(tree);

  return calls;
}
